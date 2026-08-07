"""Target & people lookups for the new-message composer.

Composes the MattermostClient primitives into the lean `Target` whitelist the
frontend picker consumes, orders channels by recency, and caches the target list
per (user_id, account_id). The owner check is the caller's (the endpoint resolves
the account via get_mm_client_for_card, which 404s a wrong owner) and happens
BEFORE any cache read, so a cache hit is never the path that skips authorization.
"""

from __future__ import annotations

import asyncio
import re
import uuid
from dataclasses import dataclass
from time import monotonic
from typing import Any

from cachetools import TTLCache

from ..integrations.mattermost import MattermostClient
from ..models.outgoing_post import ChannelType
from ..schemas.mm_targets import Target

# Mattermost ids (channel/user/team) are 26-char lowercase alphanumerics.
_MM_ID_RE = re.compile(r"^[a-z0-9]{26}$")
# A DM person is checked against at most this many of the caller's teams before
# giving up - bounds the fan-out of is_team_member calls at submit-time.
_DM_TEAM_CHECK_MAX = 5

_TTL = 300.0  # 5 min
_MAXSIZE = 200
_REFRESH_COOLDOWN = 30.0  # min seconds between forced ?refresh=1 fetches per key
_MAX_TARGETS = 500
_PEOPLE_TEAM_FANOUT = 5
_PEOPLE_PER_TEAM = 20
_PEOPLE_MERGED = 25

_cache: TTLCache[tuple[uuid.UUID, uuid.UUID], list[Target]] = TTLCache(maxsize=_MAXSIZE, ttl=_TTL)
_last_refresh: dict[tuple[uuid.UUID, uuid.UUID], float] = {}


def invalidate(user_id: uuid.UUID) -> None:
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


async def _fetch_targets(client: MattermostClient, user_id: uuid.UUID) -> list[Target]:
    me = await client.verify_token()
    teams = {t.id: t.display_name for t in await client.list_my_teams()}
    channels = await client.list_my_channels()
    members = await client.list_my_channel_members()

    other_ids = {
        other
        for c in channels
        if c.type == ChannelType.DIRECT and c.delete_at == 0 and (other := _dm_other(c.name, me.id))
    }
    dm_users = await client.get_users_by_ids(list(other_ids)) if other_ids else {}

    targets: list[Target] = []
    for c in channels:
        if c.delete_at != 0:
            continue
        # Parse once, then branch on the enum: a raw c.type (a bare str on the
        # MM client model) would type-check against any widened whitelist below,
        # so a typo there would only surface as a 500 on the request path. This
        # way it is skipped here instead, exactly like any other unknown type.
        try:
            ctype = ChannelType(c.type)
        except ValueError:
            continue
        lv = members.get(c.id, 0)
        if ctype in (ChannelType.OPEN, ChannelType.PRIVATE):
            targets.append(
                Target(
                    kind="channel",
                    channel_id=c.id,
                    channel_type=ctype,
                    display_name=c.display_name,
                    team_id=c.team_id or None,
                    team_display_name=teams.get(c.team_id) or None,
                    last_viewed_at=lv,
                    last_post_at=c.last_post_at,
                )
            )
        elif ctype == ChannelType.DIRECT:
            other = _dm_other(c.name, me.id)
            u = dm_users.get(other) if other else None
            disp, ver = _display_from_user(u) if u else (c.display_name or "Direct bericht", 0)
            targets.append(
                Target(
                    kind="conversation",
                    channel_id=c.id,
                    channel_type=ChannelType.DIRECT,
                    display_name=disp,
                    mm_user_id=other,
                    avatar_version=ver,
                    last_viewed_at=lv,
                    last_post_at=c.last_post_at,
                )
            )
        else:  # a new ChannelType member needs its own branch above, or it lands here
            targets.append(
                Target(
                    kind="conversation",
                    channel_id=c.id,
                    channel_type=ChannelType.GROUP,
                    display_name=c.display_name or "Groepsgesprek",
                    last_viewed_at=lv,
                    last_post_at=c.last_post_at,
                )
            )

    # last_viewed_at desc; the never-viewed group (0) then falls back to
    # last_post_at desc; alphabetical is the final tiebreak.
    targets.sort(key=lambda t: (-t.last_viewed_at, -t.last_post_at, t.display_name.lower()))
    return targets[:_MAX_TARGETS]


async def get_targets(
    client: MattermostClient, user_id: uuid.UUID, account_id: uuid.UUID, *, refresh: bool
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


# ---------- Submit-time target validation + DM resolution -------------------


class TargetValidationError(Exception):
    """A channel/DM the caller may not post to. `detail` is user-facing Dutch."""

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


@dataclass(frozen=True)
class ResolvedTarget:
    """What a sendable new-message row stores, after validation. For a DM the
    channel_id has already been created (create_direct_channel), so the row
    always satisfies ck_outgoing_sendable_has_route on insert."""

    account_id: uuid.UUID
    channel_id: str
    channel_type: ChannelType
    channel_display_name: str
    team_display_name: str | None


async def _find_channel_target(
    client: MattermostClient, user_id: uuid.UUID, account_id: uuid.UUID, channel_id: str
) -> Target | None:
    """A channel_id must be one the user can actually post to (in their target
    list). If it is not in the cached list it may just be newer than the cache,
    so refresh ONCE before rejecting."""
    targets = await get_targets(client, user_id, account_id, refresh=False)
    match = next((t for t in targets if t.channel_id == channel_id), None)
    if match is None:
        targets = await get_targets(client, user_id, account_id, refresh=True)
        match = next((t for t in targets if t.channel_id == channel_id), None)
    return match


async def resolve_target(
    client: MattermostClient,
    user_id: uuid.UUID,
    account_id: uuid.UUID,
    *,
    channel_id: str | None,
    dm_user_id: str | None,
    dry_run: bool = False,
) -> ResolvedTarget:
    """Validate a submit-time target (the client is not a security boundary) and,
    for a DM, resolve the person to a real channel_id before the row is inserted.
    Raises TargetValidationError (-> 400) on anything the caller may not send to.

    `dry_run` (read-only mode) refuses the DM path: resolving a person means a
    create_direct_channel write on the live server, which read-only mode forbids.
    A channel target stays fully resolvable (read-only)."""
    if channel_id is not None:
        if not _MM_ID_RE.match(channel_id):
            raise TargetValidationError("ongeldig kanaal-id")
        match = await _find_channel_target(client, user_id, account_id, channel_id)
        if match is None:
            raise TargetValidationError("dit kanaal staat niet in je Mattermost-kanalen")
        return ResolvedTarget(
            account_id=account_id,
            channel_id=match.channel_id or channel_id,
            channel_type=match.channel_type or ChannelType.OPEN,
            channel_display_name=match.display_name,
            team_display_name=match.team_display_name,
        )

    # DM: the person must share a team with the caller (MM would reject a DM
    # otherwise, and RestrictDirectMessage='team' makes it a real gate).
    if not dm_user_id or not _MM_ID_RE.match(dm_user_id):
        raise TargetValidationError("ongeldige persoon")
    if dry_run:
        raise TargetValidationError(
            "In read-only modus (WAGGLE_DRY_RUN) kun je geen nieuw direct bericht starten."
        )
    me = await client.verify_token()
    teams = await client.list_my_teams()
    shares_team = False
    for team in teams[:_DM_TEAM_CHECK_MAX]:
        if await client.is_team_member(team.id, dm_user_id):
            shares_team = True
            break
    if not shares_team:
        raise TargetValidationError("je kunt deze persoon geen bericht sturen (geen gedeeld team)")
    channel = await client.create_direct_channel(me.id, dm_user_id)
    person = await client.get_user_short(dm_user_id)
    return ResolvedTarget(
        account_id=account_id,
        channel_id=channel.id,
        channel_type=ChannelType.DIRECT,
        channel_display_name=person.display_name,
        team_display_name=None,
    )
