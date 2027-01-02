"""Target & people lookups for the new-message composer, plus the Postvak legs
and the sidebar arrangement of the channel overview.

Composes the MattermostClient primitives into the lean `Target` whitelist the
frontend picker consumes, orders channels by recency, and caches the target list
per (user_id, account_id). The owner check is the caller's (the endpoint resolves
the account via get_mm_client_for_card, which 404s a wrong owner) and happens
BEFORE any cache read, so a cache hit is never the path that skips authorization.

The same entry also holds what the Postvak needs and cannot afford to re-fetch
every 30 seconds: the caller's teams, their sidebar categories and the
participant names of group conversations. None of the three changes between
polls, and a second cache on a shorter timer is what this one exists to avoid.
The arrangement reuses those teams and categories and adds the team order.
"""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass, field
from time import monotonic

from cachetools import TTLCache

from ..coercion import as_str
from ..integrations.mattermost import (
    MattermostClient,
    MMSidebarCategory,
    MMTeam,
    user_avatar_version,
    user_display_name,
)
from ..mm_ids import MM_ID_RE
from ..models.outgoing_post import ChannelType
from ..schemas.mm_sidebar import (
    Sidebar,
    SidebarCategory,
    SidebarCategoryKind,
    SidebarSorting,
    TeamSidebar,
)
from ..schemas.mm_targets import Target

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
_CATEGORY_FANOUT = 5
_GROUP_FANOUT = 5
_GROUP_MEMBER_PAGE = 20
_GROUP_NAMES = 5


@dataclass(frozen=True)
class _CachedTarget:
    """A Target plus the MM slugs it was built from. The slugs never leave this
    module: `get_channel_candidates` turns them into a finished reference, and
    `Target` stays the whitelist its own docstring claims."""

    target: Target
    channel_name: str  # "" for D/G
    team_name: str  # "" for D/G, or an O/P channel whose team is unknown


@dataclass(frozen=True)
class PostvakContext:
    """The Postvak legs that do not move between polls."""

    teams: list[MMTeam]
    categories: list[MMSidebarCategory]


@dataclass(frozen=True)
class GroupBrief:
    """What a group conversation is called, and who is in it. The names are
    joined for the row's title; the ids draw the avatars."""

    label: str
    participant_ids: tuple[str, ...]


@dataclass
class _CachedAccount:
    """One entry per (user_id, account_id). Every half fills lazily, so the
    composer never pays for the Postvak legs and the Postvak never pays for the
    target list. Neither pays for the team order."""

    targets: list[_CachedTarget] | None = None
    postvak: PostvakContext | None = None
    groups: dict[str, GroupBrief] = field(default_factory=dict)
    my_id: str | None = None
    team_order: list[str] | None = None


_cache: TTLCache[tuple[uuid.UUID, uuid.UUID], _CachedAccount] = TTLCache(maxsize=_MAXSIZE, ttl=_TTL)
_last_refresh: dict[tuple[uuid.UUID, uuid.UUID], float] = {}


def _entry(user_id: uuid.UUID, account_id: uuid.UUID) -> _CachedAccount:
    key = (user_id, account_id)
    entry = _cache.get(key)
    if entry is None:
        entry = _CachedAccount()
        _cache[key] = entry
    return entry


def invalidate(user_id: uuid.UUID) -> None:
    """Drop everything cached for a user, and the refresh cooldowns. Called on
    MM-account unlink, on a token replacement and on account deletion, so a
    re-link or a new token never serves stale (or another account's) channels."""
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


async def _fetch_targets(client: MattermostClient, user_id: uuid.UUID) -> list[_CachedTarget]:
    me = await client.verify_token()
    teams = {t.id: t for t in await client.list_my_teams()}
    channels = await client.list_my_channels()
    members = {m.channel_id: m for m in await client.list_my_channel_memberships()}

    other_ids = {
        other
        for c in channels
        if c.type == ChannelType.DIRECT and c.delete_at == 0 and (other := _dm_other(c.name, me.id))
    }
    dm_users = await client.get_users_by_ids(list(other_ids)) if other_ids else {}

    targets: list[_CachedTarget] = []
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
        member = members.get(c.id)
        lv = member.last_viewed_at_ms if member else 0
        muted = member.muted if member else False
        if ctype in (ChannelType.OPEN, ChannelType.PRIVATE):
            team = teams.get(c.team_id)
            targets.append(
                _CachedTarget(
                    target=Target(
                        kind="channel",
                        channel_id=c.id,
                        channel_type=ctype,
                        display_name=c.display_name,
                        team_id=c.team_id or None,
                        team_display_name=team.display_name if team else None,
                        last_viewed_at=lv,
                        last_post_at=c.last_post_at,
                        muted=muted,
                    ),
                    channel_name=c.name,
                    team_name=team.name if team else "",
                )
            )
        elif ctype == ChannelType.DIRECT:
            other = _dm_other(c.name, me.id)
            u = dm_users.get(other) if other else None
            disp = user_display_name(u) if u else (c.display_name or "Direct bericht")
            ver = user_avatar_version(u)
            targets.append(
                _CachedTarget(
                    target=Target(
                        kind="conversation",
                        channel_id=c.id,
                        channel_type=ChannelType.DIRECT,
                        display_name=disp,
                        mm_user_id=other,
                        username=(as_str(u.get("username")) or None) if u else None,
                        avatar_version=ver,
                        last_viewed_at=lv,
                        last_post_at=c.last_post_at,
                        muted=muted,
                    ),
                    channel_name="",
                    team_name="",
                )
            )
        else:  # a new ChannelType member needs its own branch above, or it lands here
            targets.append(
                _CachedTarget(
                    target=Target(
                        kind="conversation",
                        channel_id=c.id,
                        channel_type=ChannelType.GROUP,
                        display_name=c.display_name or "Groepsgesprek",
                        last_viewed_at=lv,
                        last_post_at=c.last_post_at,
                        muted=muted,
                    ),
                    channel_name="",
                    team_name="",
                )
            )

    # last_viewed_at desc; the never-viewed group (0) then falls back to
    # last_post_at desc; alphabetical is the final tiebreak.
    targets.sort(
        key=lambda c: (
            -c.target.last_viewed_at,
            -c.target.last_post_at,
            c.target.display_name.lower(),
        )
    )
    return targets[:_MAX_TARGETS]


async def _get_cached(
    client: MattermostClient, user_id: uuid.UUID, account_id: uuid.UUID, *, refresh: bool
) -> list[_CachedTarget]:
    key = (user_id, account_id)
    force = False
    if refresh:
        now = monotonic()
        if now - _last_refresh.get(key, 0.0) >= _REFRESH_COOLDOWN:
            force = True
            _last_refresh[key] = now
    entry = _entry(user_id, account_id)
    if not force and entry.targets is not None:
        return entry.targets
    entry.targets = await _fetch_targets(client, user_id)
    # Deliberately no re-insert: that would restart the TTL of the whole entry,
    # and the Postvak legs in it were not refreshed. They would then outlive the
    # 300 seconds their own docstring promises, seeded from a stale sidebar.
    return entry.targets


async def get_targets(
    client: MattermostClient, user_id: uuid.UUID, account_id: uuid.UUID, *, refresh: bool
) -> list[Target]:
    return [c.target for c in await _get_cached(client, user_id, account_id, refresh=refresh)]


# ---------- Postvak legs: teams, sidebar categories, group names ------------


async def get_postvak_context(
    client: MattermostClient, user_id: uuid.UUID, account_id: uuid.UUID, *, my_id: str
) -> PostvakContext:
    """The caller's teams plus their sidebar categories, cached for the same
    300 seconds as the target list. The Postvak polls every 30, and neither the
    team list nor the sidebar changes at that rate. The owner check is the
    caller's and runs before this, exactly as for get_targets."""
    entry = _entry(user_id, account_id)
    if entry.postvak is not None:
        return entry.postvak

    entry.my_id = my_id
    teams = await client.list_my_teams()
    sem = asyncio.Semaphore(_CATEGORY_FANOUT)

    async def _leg(team_id: str) -> list[MMSidebarCategory]:
        async with sem:
            return await client.list_sidebar_categories(my_id, team_id)

    legs = await asyncio.gather(*[_leg(t.id) for t in teams])
    entry.postvak = PostvakContext(teams=teams, categories=[c for cats in legs for c in cats])
    return entry.postvak


_SIDEBAR_KINDS: dict[str, SidebarCategoryKind] = {
    "favorites": "favorites",
    "channels": "channels",
}
_SIDEBAR_SORTINGS: dict[str, SidebarSorting] = {"recent": "recent", "manual": "manual"}


async def _get_team_order(client: MattermostClient, entry: _CachedAccount, my_id: str) -> list[str]:
    if entry.team_order is None:
        entry.team_order = await client.get_team_order(my_id)
    return entry.team_order


async def get_sidebar(
    client: MattermostClient, user_id: uuid.UUID, account_id: uuid.UUID
) -> Sidebar:
    """How the caller arranged teams and channels in Mattermost, cached for the
    same 300 seconds as the Postvak legs it is built from. After the Postvak only
    the team order is left to fetch. Direct messages are left out, because the
    channel overview groups those per server. The owner check is the caller's
    and runs before this, exactly as for get_targets."""
    entry = _entry(user_id, account_id)
    my_id = entry.my_id or (await client.verify_token()).id
    context, team_order = await asyncio.gather(
        get_postvak_context(client, user_id, account_id, my_id=my_id),
        _get_team_order(client, entry, my_id),
    )
    return Sidebar(
        team_order=team_order,
        teams=[
            TeamSidebar(
                team_id=team.id,
                categories=[
                    SidebarCategory(
                        id=c.id,
                        kind=_SIDEBAR_KINDS.get(c.type, "custom"),
                        display_name=c.display_name,
                        sorting=_SIDEBAR_SORTINGS.get(c.sorting, "alpha"),
                        collapsed=c.collapsed,
                        channel_ids=list(c.channel_ids),
                    )
                    for c in context.categories
                    if c.team_id == team.id and c.type != "direct_messages"
                ],
            )
            for team in context.teams
        ],
    )


async def get_group_briefs(
    client: MattermostClient,
    user_id: uuid.UUID,
    account_id: uuid.UUID,
    *,
    my_id: str,
    channel_ids: list[str],
) -> dict[str, GroupBrief]:
    """Participants of group conversations, whose own name is a hash.
    One MM call per group channel, so it is cached per channel: a Postvak poll
    otherwise repeats the whole fan-out every 30 seconds. The ids come from the
    same member list the names do, so an avatar costs no second call."""
    entry = _entry(user_id, account_id)
    missing = [cid for cid in channel_ids if cid not in entry.groups]
    if missing:
        sem = asyncio.Semaphore(_GROUP_FANOUT)

        async def _leg(channel_id: str) -> tuple[str, GroupBrief]:
            async with sem:
                members = await client.list_channel_members(channel_id, limit=_GROUP_MEMBER_PAGE)
            others = [m for m in members if m.id != my_id][:_GROUP_NAMES]
            return channel_id, GroupBrief(
                label=", ".join(m.display_name for m in others),
                participant_ids=tuple(m.id for m in others),
            )

        for cid, brief in await asyncio.gather(*[_leg(c) for c in missing]):
            entry.groups[cid] = brief
    return {cid: entry.groups[cid] for cid in channel_ids}


@dataclass(frozen=True)
class ChannelCandidate:
    """One row of the `~channel` typeahead. `reference` is the finished insert
    text, so the slugs it is built from stay in this module."""

    target: Target
    same_team: bool
    reference: str


async def get_channel_candidates(
    client: MattermostClient,
    user_id: uuid.UUID,
    account_id: uuid.UUID,
    *,
    query: str,
    channel_id: str | None,
    limit: int,
) -> list[ChannelCandidate]:
    """Channels across every team of the account, for the `~channel` typeahead.

    Reads the cached target list, so a keystroke costs no Mattermost request.
    O/P only: a DM or group conversation has neither a `~slug` nor a team, so no
    reference to it exists. A bare `~slug` linkifies against the reader's current
    team only, so a channel outside it is referred to by its absolute URL.
    """
    cached = await _get_cached(client, user_id, account_id, refresh=False)
    current = next((c.target.team_id for c in cached if c.target.channel_id == channel_id), None)
    q = query.strip().lower()
    same: list[ChannelCandidate] = []
    other: list[ChannelCandidate] = []
    for c in cached:
        if c.target.kind != "channel":
            continue
        if q and q not in c.target.display_name.lower() and q not in c.channel_name.lower():
            continue
        is_same = bool(current) and c.target.team_id == current
        reference = (
            f"~{c.channel_name}"
            if is_same
            else client.build_channel_url(c.team_name, c.channel_name)
        )
        row = ChannelCandidate(target=c.target, same_team=is_same, reference=reference)
        (same if is_same else other).append(row)
    return (same + other)[:limit]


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
        if not MM_ID_RE.match(channel_id):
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
    if not dm_user_id or not MM_ID_RE.match(dm_user_id):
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
