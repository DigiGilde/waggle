"""Target & people lookups for the card-less composer.

Composes the MattermostClient primitives into the lean `Target` whitelist the
frontend picker consumes, orders channels by recency, and caches the target list
per (user_id, account_id). The owner check is the caller's (the endpoint resolves
the account via get_mm_client_for_card, which 404s a wrong owner) and happens
BEFORE any cache read, so a cache hit is never the path that skips authorization.
"""

from __future__ import annotations

import asyncio
from time import monotonic
from typing import Any

from cachetools import TTLCache

from ..integrations.mattermost import MattermostClient
from ..schemas.mm_targets import Target

_TTL = 300.0  # 5 min
_MAXSIZE = 200
_REFRESH_COOLDOWN = 30.0  # min seconds between forced ?refresh=1 fetches per key
_MAX_TARGETS = 500
_PEOPLE_TEAM_FANOUT = 5
_PEOPLE_PER_TEAM = 20
_PEOPLE_MERGED = 25

_cache: TTLCache[tuple[str, str], list[Target]] = TTLCache(maxsize=_MAXSIZE, ttl=_TTL)
_last_refresh: dict[tuple[str, str], float] = {}


def invalidate(user_id: str) -> None:
    """Drop every cached target list and refresh-cooldown for a user. Called on
    MM-account unlink and on account deletion so a re-link never serves stale
    (or another account's) channels."""
    for key in [k for k in list(_cache.keys()) if k[0] == user_id]:
        _cache.pop(key, None)
    for key in [k for k in list(_last_refresh.keys()) if k[0] == user_id]:
        _last_refresh.pop(key, None)


def _dm_other(name: str, my_id: str) -> str | None:
    """The other participant's id in a DM channel name 'idA__idB'. None if the
    name is not a two-id DM name."""
    parts = name.split("__")
    if len(parts) != 2:
        return None
    a, b = parts
    return b if a == my_id else a


def _display_from_user(u: dict[str, Any]) -> tuple[str, int]:
    first = (u.get("first_name") or "").strip()
    last = (u.get("last_name") or "").strip()
    nick = (u.get("nickname") or "").strip()
    username = u.get("username") or ""
    disp = f"{first} {last}".strip() or nick or username
    lpu = u.get("last_picture_update")
    return disp, (int(lpu) if isinstance(lpu, int) else 0)


async def _fetch_targets(client: MattermostClient, user_id: str) -> list[Target]:
    me = await client.verify_token()
    teams = {t.id: t.display_name for t in await client.list_my_teams()}
    channels = await client.list_my_channels()
    members = await client.list_my_channel_members()

    other_ids = {
        other
        for c in channels
        if c.type == "D" and c.delete_at == 0 and (other := _dm_other(c.name, me.id))
    }
    dm_users = await client.get_users_by_ids(list(other_ids)) if other_ids else {}

    targets: list[Target] = []
    for c in channels:
        if c.delete_at != 0:
            continue
        lv = members.get(c.id, 0)
        if c.type in ("O", "P"):
            targets.append(
                Target(
                    kind="channel",
                    channel_id=c.id,
                    channel_type=c.type,
                    display_name=c.display_name,
                    team_id=c.team_id or None,
                    team_display_name=teams.get(c.team_id) or None,
                    last_viewed_at=lv,
                    last_post_at=c.last_post_at,
                )
            )
        elif c.type == "D":
            other = _dm_other(c.name, me.id)
            u = dm_users.get(other) if other else None
            disp, ver = _display_from_user(u) if u else (c.display_name or "Direct bericht", 0)
            targets.append(
                Target(
                    kind="conversation",
                    channel_id=c.id,
                    channel_type="D",
                    display_name=disp,
                    mm_user_id=other,
                    avatar_version=ver,
                    last_viewed_at=lv,
                    last_post_at=c.last_post_at,
                )
            )
        elif c.type == "G":
            targets.append(
                Target(
                    kind="conversation",
                    channel_id=c.id,
                    channel_type="G",
                    display_name=c.display_name or "Groepsgesprek",
                    last_viewed_at=lv,
                    last_post_at=c.last_post_at,
                )
            )
        # Unknown channel types are dropped: the whitelist never forwards them.

    # last_viewed_at desc; the never-viewed group (0) then falls back to
    # last_post_at desc; alphabetical is the final tiebreak.
    targets.sort(key=lambda t: (-t.last_viewed_at, -t.last_post_at, t.display_name.lower()))
    return targets[:_MAX_TARGETS]


async def get_targets(
    client: MattermostClient, user_id: str, account_id: str, *, refresh: bool
) -> list[Target]:
    key = (user_id, account_id)
    force = False
    if refresh:
        now = monotonic()
        if now - _last_refresh.get(key, 0.0) >= _REFRESH_COOLDOWN:
            force = True
            _last_refresh[key] = now
    if not force and key in _cache:
        return _cache[key]
    targets = await _fetch_targets(client, user_id)
    _cache[key] = targets
    return targets


async def get_people(client: MattermostClient, query: str, team_ids: list[str]) -> list[Target]:
    """Server-wide people search, fanned out across up to 5 of the caller's teams.
    team_ids are validated against the caller's own teams (an attacker cannot
    fan a search into a team they are not in); with none given, the first 5
    teams are used."""
    my_teams = {t.id for t in await client.list_my_teams()}
    if team_ids:
        tids = [t for t in team_ids if t in my_teams][:_PEOPLE_TEAM_FANOUT]
    else:
        tids = list(my_teams)[:_PEOPLE_TEAM_FANOUT]
    if not tids:
        return []

    sem = asyncio.Semaphore(_PEOPLE_TEAM_FANOUT)

    async def _leg(tid: str):
        async with sem:
            return await client.search_people(query, team_id=tid, limit=_PEOPLE_PER_TEAM)

    legs = await asyncio.gather(*[_leg(t) for t in tids])
    seen: dict[str, Target] = {}
    for users in legs:
        for u in users:
            if u.id not in seen:
                seen[u.id] = Target(
                    kind="person",
                    mm_user_id=u.id,
                    username=u.username,
                    display_name=u.display_name,
                    avatar_version=u.last_picture_update,
                )
    return list(seen.values())[:_PEOPLE_MERGED]
