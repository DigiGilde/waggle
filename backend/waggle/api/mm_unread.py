"""The Postvak: unread Mattermost channels and threads, and the read cursor.

Read-only except for the `/read` endpoints, which are the only place a read
cursor moves - rendering a row never marks anything read - and the two follow
settings, which change what Mattermost counts as unread from then on. Every
endpoint is account-scoped, because a 26-character Mattermost id is not unique
across servers, and every channel id in a request is checked against the
caller's own memberships before any other lookup: naming a channel must not be
a way to learn anything about it, down to whether it exists, for someone who is
not in it.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from ..coercion import as_str
from ..config import Settings
from ..integrations.mattermost import (
    MattermostClient,
    MattermostError,
    MMChannelBrief,
    MMChannelMembership,
    MMSidebarCategory,
    MMThreadSummary,
    user_display_name,
)
from ..mm_errors import refuse_dry_run
from ..mm_ids import MM_ID_PATTERN
from ..models import User
from ..models.triage_rule import TriagePriority, TriageScope
from ..schemas.unread import (
    AutoFollowThreadsResponse,
    ChannelReadAllResponse,
    ChannelReadResponse,
    ThreadFollowResponse,
    ThreadPostsResponse,
    ThreadReadResponse,
    TriageChannelRule,
    TriageChannelRuleList,
    TriageRuleCleared,
    TriageRuleRead,
    UnreadList,
    UnreadPostsResponse,
    UnreadRow,
    UnreadThread,
)
from ..services import triage_service
from ..services.mm_targets_service import get_group_briefs, get_postvak_context
from ..services.unread_service import (
    mention_count,
    resolve_crt_enabled,
    seed_priority,
    unread_count,
)
from .auth import limiter

# get_mm_client_for_card is account_id-based despite its name: it resolves the
# account scoped to the owner and 404s otherwise, which is the ownership check
# every endpoint here needs before it spends a token.
from .deps import db_session, get_mm_client_for_card, require_user, settings_dep
from .mm_context import ordered_posts
from .mm_shared import (
    map_mm_errors,
    membership_map,
    my_mm_id,
    require_member,
)
from .mm_thread import build_thread_payload, collect_user_ids, current_user_payload, shape_messages
from .rate_limits import RATE_LIMITED

router = APIRouter(prefix="/mm", tags=["mattermost"])

_THREAD_FANOUT = 5
# A channel we hold a membership for but no channel row - an archived channel or
# one of a deleted team, which /users/me/channels leaves out. It reads as fully
# read rather than as everything-unread.
_UNKNOWN_CHANNEL = MMChannelBrief(id="", type="O", display_name="", name="", team_id="")

MmIdPath = Annotated[str, Path(pattern=MM_ID_PATTERN)]
MmIdQuery = Annotated[str, Query(pattern=MM_ID_PATTERN)]
MmIdField = Annotated[str, Field(pattern=MM_ID_PATTERN)]


class ChannelReadRequest(BaseModel):
    account_id: uuid.UUID
    # The oldest post the user did NOT see: `set_post_unread` makes the named
    # post the first unread one. Never "now", which would swallow a mention that
    # arrived while the user was reading.
    post_id: MmIdField


class ChannelReadAllRequest(BaseModel):
    account_id: uuid.UUID


class AutoFollowThreadsRequest(BaseModel):
    account_id: uuid.UUID
    enabled: bool


class ThreadFollowRequest(BaseModel):
    account_id: uuid.UUID
    # Checked against the caller's memberships before the thread is touched.
    channel_id: MmIdField
    following: bool


class TriageRuleRequest(BaseModel):
    account_id: uuid.UUID
    scope: TriageScope
    # A channel id or a team id, checked against the caller's own memberships.
    scope_id: MmIdField
    priority: TriagePriority


class ThreadReadRequest(BaseModel):
    account_id: uuid.UUID
    # Checked against the caller's memberships before the thread is touched.
    channel_id: MmIdField
    timestamp: Annotated[int, Field(ge=0)]


async def _channels(client: MattermostClient) -> list[MMChannelBrief]:
    try:
        return await client.list_my_channels()
    except MattermostError as e:
        # The channel list answers 404 for a user who is in no channels at all;
        # that is an empty Postvak, not a broken account.
        if e.status_code == 404:
            return []
        raise


def _dm_other(name: str, my_id: str) -> str:
    """The other participant in a DM channel name `idA__idB`; "" if not one."""
    parts = name.split("__")
    if len(parts) != 2:
        return ""
    a, b = parts
    return b if a == my_id else a


async def _labels(
    client: MattermostClient,
    channels: list[MMChannelBrief],
    my_id: str,
    *,
    user_id: uuid.UUID,
    account_id: uuid.UUID,
) -> tuple[dict[str, str], dict[str, list[str]]]:
    """Display names and participants, for DM and group channels resolved from
    the people in them: a DM's own name is `idA__idB` and a group's is a hash.

    The participants fall out of the lookups the names already need, so the
    avatars on a row cost no extra Mattermost call.
    """
    labels = {c.id: c.display_name for c in channels}
    participants: dict[str, list[str]] = {}

    dm_others = {c.id: _dm_other(c.name, my_id) for c in channels if c.type == "D"}
    users = await client.get_users_by_ids(sorted(set(dm_others.values()) - {""}))
    for cid, other in dm_others.items():
        labels[cid] = user_display_name(users.get(other)) or labels[cid] or "Direct bericht"
        participants[cid] = [other] if other else []

    groups = await get_group_briefs(
        client,
        user_id,
        account_id,
        my_id=my_id,
        channel_ids=[c.id for c in channels if c.type == "G"],
    )
    for cid, brief in groups.items():
        labels[cid] = brief.label or labels[cid] or "Groepsgesprek"
        participants[cid] = list(brief.participant_ids)
    return labels, participants


async def _thread_legs(
    client: MattermostClient, my_id: str, team_ids: list[str]
) -> list[MMThreadSummary]:
    """Unread threads for every team, concurrently. The only per-team leg left
    on the poll path: the sidebar categories come from the cached context.

    Every team's list also carries all DM and group threads, so those arrive
    once per team and are kept once."""
    sem = asyncio.Semaphore(_THREAD_FANOUT)

    async def leg(tid: str) -> list[MMThreadSummary]:
        async with sem:
            threads, _total = await client.list_unread_threads(my_id, tid)
        return threads

    legs = await asyncio.gather(*[leg(t) for t in team_ids])
    return list({t.id: t for ts in legs for t in ts}.values())


def _priority_source(
    categories: list[MMSidebarCategory], channel_id: str, *, muted: bool
) -> Literal["muted", "sidebar", "default"]:
    if muted:
        return "muted"
    return "sidebar" if any(channel_id in c.channel_ids for c in categories) else "default"


@dataclass(frozen=True)
class _ThreadRollup:
    """One unread thread, as the row arithmetic needs it. Only the id reaches
    the client: the counts are already in the row's own totals."""

    id: str
    unread_count: int
    mention_count: int
    last_activity_at: int


def _threads_by_channel(threads: list[MMThreadSummary]) -> dict[str, list[_ThreadRollup]]:
    """The unread threads of every channel, newest reply first."""
    out: dict[str, list[_ThreadRollup]] = {}
    for t in threads:
        if not (t.unread_replies or t.unread_mentions):
            continue
        out.setdefault(t.channel_id, []).append(
            _ThreadRollup(
                id=t.id,
                unread_count=t.unread_replies,
                mention_count=t.unread_mentions,
                last_activity_at=t.last_reply_at_ms,
            )
        )
    for items in out.values():
        items.sort(key=lambda t: -t.last_activity_at)
    return out


def _unread_after(messages: list[dict[str, Any]], last_viewed_at_ms: int) -> list[str]:
    """The posts newer than the read cursor, oldest first.

    `posts/unread` silently returns the most recent page of *read* history when
    nothing is unread, so a returned post is only unread once it beats the
    cursor. Your own posts count too: Mattermost's unread counts do not look at
    the author, so a post of yours past the cursor ("Markeer als ongelezen")
    keeps the row open and has to be something the cursor can be moved past.
    """
    cutoff = datetime.fromtimestamp(last_viewed_at_ms / 1000, tz=UTC)
    return [m["post_id"] for m in messages if datetime.fromisoformat(m["posted_at"]) > cutoff]


@router.get("/unread", response_model=UnreadList, responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def mm_unread(
    request: Request,
    account_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> UnreadList:
    """Everything unread on one linked server, as one row per channel.

    A row carries its counts, its mention count, whether it is muted, the
    priority seeded from the Mattermost sidebar plus where that came from, and
    the ids of the threads inside it that still have unread replies. Its count
    is the channel's own unread plus those threads', because the reader sees one
    stream. A muted channel counts in full, unlike in Mattermost, and seeds
    Meelezen; a channel the user hid gets a row only for a mention. `threads`
    is empty when Collapsed Reply Threads is off for this user - with it off,
    replies are already inside the channel counts.

    Nothing here moves a read cursor. 401 when the linked token no longer works,
    404 when the account is not yours, 502 when Mattermost cannot be reached.

    Rate limit: 60/minute."""
    client = await get_mm_client_for_card(session, settings, user.id, account_id)
    rules = triage_service.index(await triage_service.list_rules(session, user.id, account_id))
    async with map_mm_errors():
        my_id = await my_mm_id(client)
        crt = await resolve_crt_enabled(client, my_id)
        memberships = await membership_map(client)
        channels = await _channels(client)
        context = await get_postvak_context(client, user.id, account_id, my_id=my_id)
        categories = context.categories
        threads = await _thread_legs(client, my_id, [t.id for t in context.teams])

        live: list[tuple[MMChannelBrief, MMChannelMembership]] = []
        for c in channels:
            member = memberships.get(c.id)
            if member is None or c.delete_at != 0:
                continue
            live.append((c, member))

        by_channel = _threads_by_channel(threads) if crt else {}

        shown: list[
            tuple[MMChannelBrief, MMChannelMembership, int, int, triage_service.Effective]
        ] = []
        for c, member in live:
            rows_threads = by_channel.get(c.id, [])
            unread = unread_count(c, member, crt=crt) + sum(t.unread_count for t in rows_threads)
            mentions = mention_count(member, crt=crt) + sum(t.mention_count for t in rows_threads)
            if not (unread or mentions):
                continue
            effective = triage_service.resolve(
                rules,
                channel_id=c.id,
                team_id=c.team_id or None,
                seed=seed_priority(categories, c.id, muted=member.muted),
                seed_source=_priority_source(categories, c.id, muted=member.muted),
            )
            if effective.priority == TriagePriority.HIDDEN and not mentions:
                continue
            shown.append((c, member, unread, mentions, effective))

        labels, participants = await _labels(
            client,
            [c for c, *_ in shown],
            my_id,
            user_id=user.id,
            account_id=account_id,
        )

        # Both: the display name labels the row, the slug builds its permalinks.
        team_names = {t.id: t.display_name for t in context.teams}
        team_slugs = {t.id: t.name for t in context.teams}

        rows: list[UnreadRow] = []
        for c, member, unread, mentions, effective in shown:
            rows_threads = by_channel.get(c.id, [])
            rows.append(
                UnreadRow(
                    channel_id=c.id,
                    channel_type=c.type,
                    display_name=labels.get(c.id, c.display_name),
                    participant_ids=participants.get(c.id, []),
                    team_id=c.team_id or None,
                    team_display_name=team_names.get(c.team_id) or None,
                    team_name=team_slugs.get(c.team_id) or None,
                    unread_count=unread,
                    mention_count=mentions,
                    muted=member.muted,
                    auto_follow_threads=member.auto_follow_threads,
                    threads=[UnreadThread(id=t.id) for t in rows_threads],
                    priority=effective.priority,
                    priority_source=effective.source,
                    last_activity_at=max(
                        [c.last_post_at, *(t.last_activity_at for t in rows_threads)]
                    ),
                )
            )

    rows.sort(key=lambda r: (-r.mention_count, -r.last_activity_at))
    return UnreadList(items=rows)


@router.get("/unread/triage", response_model=TriageChannelRuleList, responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def mm_unread_list_triage(
    request: Request,
    account_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
    priority: TriagePriority | None = None,
) -> TriageChannelRuleList:
    """Your channel overrides on one server, named, optionally of one priority.

    This is how a hidden channel is found again: it has no row on either page.
    A rule for a channel you have left, or one that was archived, comes back
    with `display_name` null - it can still be cleared.

    401 when the linked token no longer works, 404 when the account is not
    yours, 502 when Mattermost cannot be reached.

    Rate limit: 60/minute."""
    client = await get_mm_client_for_card(session, settings, user.id, account_id)
    rules = [
        r
        for r in await triage_service.list_rules(session, user.id, account_id)
        if r.scope == TriageScope.CHANNEL and (priority is None or r.priority == priority)
    ]
    if not rules:
        return TriageChannelRuleList(items=[])
    async with map_mm_errors():
        my_id = await my_mm_id(client)
        wanted = {r.scope_id for r in rules}
        channels = [c for c in await _channels(client) if c.id in wanted and c.delete_at == 0]
        labels, _ = await _labels(client, channels, my_id, user_id=user.id, account_id=account_id)
        context = await get_postvak_context(client, user.id, account_id, my_id=my_id)
    teams = {t.id: t.display_name for t in context.teams}
    by_id = {c.id: c for c in channels}
    items: list[TriageChannelRule] = []
    for r in rules:
        c = by_id.get(r.scope_id)
        items.append(
            TriageChannelRule(
                channel_id=r.scope_id,
                priority=r.priority,
                display_name=labels.get(r.scope_id) or None,
                channel_type=c.type if c else None,
                team_display_name=(teams.get(c.team_id) if c else None) or None,
            )
        )
    return TriageChannelRuleList(items=items)


@router.put("/unread/triage", response_model=TriageRuleRead, responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def mm_unread_set_triage(
    request: Request,
    body: TriageRuleRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> TriageRuleRead:
    """Put a channel in the Postvak or in Meelezen yourself, or hide it.

    The Postvak seeds that split from your Mattermost sidebar; this is how you
    disagree with it. The rule outranks the seed from here on, so reorganising
    the sidebar no longer moves this channel - `DELETE` hands it back.

    `scope` is `channel` today. `team` is accepted and stored, and resolution
    already reads it, but nothing in the app writes one yet.

    401 when the linked token no longer works, 404 when the account is not
    yours or you are not in that channel or team, 422 on an id that is not a
    Mattermost id, 502 when Mattermost cannot be reached.

    Rate limit: 60/minute."""
    client = await get_mm_client_for_card(session, settings, user.id, body.account_id)
    async with map_mm_errors():
        if body.scope == TriageScope.CHANNEL:
            require_member(await membership_map(client), body.scope_id)
        elif body.scope_id not in {t.id for t in await client.list_my_teams()}:
            raise HTTPException(status_code=404, detail="team not found")

    rule = await triage_service.set_rule(
        session,
        user.id,
        body.account_id,
        scope=body.scope,
        scope_id=body.scope_id,
        priority=body.priority,
    )
    await session.commit()
    return TriageRuleRead(
        account_id=rule.account_id,
        scope=rule.scope,
        scope_id=rule.scope_id,
        priority=rule.priority,
    )


@router.delete("/unread/triage", response_model=TriageRuleCleared, responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def mm_unread_clear_triage(
    request: Request,
    account_id: uuid.UUID,
    scope: TriageScope,
    scope_id: MmIdQuery,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> TriageRuleCleared:
    """Drop your override and let the Mattermost sidebar decide again.

    Membership is deliberately not checked: a channel you have left is exactly
    one you want to be able to clean up. Nothing is asked of Mattermost, so
    this works while it is unreachable too. Idempotent - `cleared` is false
    when there was nothing there.

    404 when the account is not yours, 422 on an id that is not a Mattermost
    id. Rate limit: 60/minute."""
    await get_mm_client_for_card(session, settings, user.id, account_id)
    cleared = await triage_service.clear_rule(
        session, user.id, account_id, scope=scope, scope_id=scope_id
    )
    await session.commit()
    return TriageRuleCleared(cleared=cleared)


@router.get(
    "/unread/channels/{channel_id}/posts",
    response_model=UnreadPostsResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("60/minute")
async def mm_unread_channel_posts(
    request: Request,
    channel_id: MmIdPath,
    account_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
    limit_before: Annotated[int, Query(ge=0, le=200)] = 0,
    limit_after: Annotated[int, Query(ge=1, le=200)] = 30,
) -> dict[str, Any]:
    """The unread messages of one channel, and only those by default.

    The Postvak promises unread messages, so `limit_before` defaults to 0 and
    read context is opt-in through "Toon eerdere berichten". `has_earlier` says
    whether Mattermost has anything before the oldest message returned.
    `unread_post_ids` names the messages that are really unread; everything else
    in `messages` is context. Mattermost's unread endpoint answers with the most
    recent page of read history when there is nothing unread, so with a count of
    zero it is not called at all and the window comes back empty.

    Shaped exactly like the thread and channel-context endpoints, so one client
    component renders all three. 401 when the linked token no longer works, 404
    when the account is not yours or you are not in this channel, 422 on an id
    that is not a Mattermost id, 502 when Mattermost cannot be reached.

    Rate limit: 60/minute."""
    client = await get_mm_client_for_card(session, settings, user.id, account_id)
    async with map_mm_errors():
        my_id = await my_mm_id(client)
        memberships = await membership_map(client)
        member = require_member(memberships, channel_id)

        crt = await resolve_crt_enabled(client, my_id)
        briefs = {c.id: c for c in await _channels(client)}
        unread = unread_count(briefs.get(channel_id) or _UNKNOWN_CHANNEL, member, crt=crt)

        messages: list[dict[str, Any]] = []
        users: dict[str, dict[str, Any]] = {}
        has_earlier = False
        if unread or mention_count(member, crt=crt):
            if member.last_viewed_at_ms == 0:
                # A member someone else added and who never opened the channel
                # has cursor 0, which posts/unread answers with an empty list.
                # Every post is unread then, so the newest page is the window.
                page = await client.get_channel_posts(
                    channel_id,
                    per_page=min(limit_before + limit_after, 200),
                    collapsed_threads=crt,
                )
            else:
                page = await client.get_unread_posts(
                    my_id,
                    channel_id,
                    limit_before=limit_before,
                    limit_after=limit_after,
                    collapsed_threads=crt,
                )
            has_earlier = bool(as_str(page.get("prev_post_id")))
            collected = ordered_posts(page)
            users = await client.get_users_by_ids(
                collect_user_ids((p for _, p in collected), my_id)
            )
            messages = shape_messages(
                collected,
                users=users,
                my_id=my_id,
                # A channel window has no root: every post in it stands on its own.
                root_post_id=None,
                saved_post_id="",
            )
        unread_ids = _unread_after(messages, member.last_viewed_at_ms)

    return {
        "channel_id": channel_id,
        "unread_count": unread,
        "unread_post_ids": unread_ids,
        "messages": messages,
        "has_earlier": has_earlier,
        "collapsed_threads": crt,
        "current_user": current_user_payload(users, my_id),
    }


@router.get(
    "/unread/threads/{thread_id}/posts",
    response_model=ThreadPostsResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("120/minute")
async def mm_unread_thread_posts(
    request: Request,
    thread_id: MmIdPath,
    account_id: uuid.UUID,
    channel_id: MmIdQuery,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> dict[str, Any]:
    """One thread's posts, with its unread replies named.

    `channel_id` is the channel the thread lives in, as the listing gives it:
    it is what makes the membership check possible before the thread is fetched,
    and a thread from another channel is refused with 400.

    The split is computed against the thread's own read cursor with Collapsed
    Reply Threads on, and against the channel's otherwise.

    401 when the linked token no longer works, 404 when the account is not yours
    or you are not in that channel, 422 on an id that is not a Mattermost id,
    502 when Mattermost cannot be reached.

    Rate limit: 120/minute - a row spends one request per thread when it expands."""
    client = await get_mm_client_for_card(session, settings, user.id, account_id)
    async with map_mm_errors():
        my_id = await my_mm_id(client)
        memberships = await membership_map(client)
        member = require_member(memberships, channel_id)

        payload = await build_thread_payload(
            client, thread_id, my_id=my_id, saved_post_id="", expect_channel_id=channel_id
        )
        # Under CRT a thread carries its own read cursor, which moves separately
        # from the channel's: splitting on the channel one misplaces the divider.
        cursor = (
            await _thread_last_viewed(client, my_id, thread_id, channel_id)
            if await resolve_crt_enabled(client, my_id)
            else member.last_viewed_at_ms
        )
        # A None cursor means the unread list does not carry this thread, so
        # nothing in it is unread whatever the channel cursor says.
        unread_ids = [] if cursor is None else _unread_after(payload["messages"], cursor)

    return {
        "thread_id": thread_id,
        "channel_id": channel_id,
        "unread_post_ids": unread_ids,
        "messages": payload["messages"],
        "current_user": payload["current_user"],
    }


@router.post(
    "/unread/channels/{channel_id}/read",
    response_model=ChannelReadResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("30/minute")
async def mm_unread_channel_read(
    request: Request,
    channel_id: MmIdPath,
    body: ChannelReadRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> ChannelReadResponse:
    """Move this channel's read cursor to the oldest post you have not seen.

    `post_id` becomes the first unread post, so it names the message just past
    the last one you read, not the last one itself. Bounded on purpose: the
    cursor lands on that post, not on the server's clock, so a mention that
    arrived while you were reading survives. The previous cursor comes back,
    which is what an undo needs.

    400 when the post is not in this channel, 401 when the linked token no
    longer works, 404 when the account is not yours or you are not in this
    channel, 422 on an id that is not a Mattermost id, 502 when Mattermost
    cannot be reached.

    Rate limit: 30/minute."""
    client = await get_mm_client_for_card(session, settings, user.id, body.account_id)
    async with map_mm_errors():
        my_id = await my_mm_id(client)
        memberships = await membership_map(client)
        member = require_member(memberships, channel_id)

        post = await client.get_post(body.post_id)
        # Without this a caller moves one channel's cursor by naming a post from
        # another one.
        if as_str(post.get("channel_id")) != channel_id:
            raise HTTPException(status_code=400, detail="post is not in this channel")
        await client.set_post_unread(my_id, body.post_id)

    return ChannelReadResponse(
        channel_id=channel_id,
        previous_last_viewed_at=member.last_viewed_at_ms,
    )


@router.post(
    "/unread/channels/{channel_id}/read-all",
    response_model=ChannelReadAllResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("30/minute")
async def mm_unread_channel_read_all(
    request: Request,
    channel_id: MmIdPath,
    body: ChannelReadAllRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> ChannelReadAllResponse:
    """Mark the whole channel read, unbounded - the primitive `/read` exists to
    avoid. It moves the cursor to Mattermost's clock, not to a post the caller
    named, so it can silently swallow a mention that arrives mid-call.

    Correct for exactly two callers: the "everything already loaded has been
    seen" case, after re-verifying against Mattermost, and the user's explicit
    mark-all-read action. Never a fallback for a caller that cannot name a
    post - that is a caller-side decision, not something this endpoint should
    paper over.

    401 when the linked token no longer works, 404 when the account is not
    yours or you are not in this channel, 422 on an id that is not a
    Mattermost id, 502 when Mattermost cannot be reached.

    Rate limit: 30/minute."""
    client = await get_mm_client_for_card(session, settings, user.id, body.account_id)
    async with map_mm_errors():
        my_id = await my_mm_id(client)
        memberships = await membership_map(client)
        member = require_member(memberships, channel_id)

        await client.mark_channel_read(my_id, channel_id)

    return ChannelReadAllResponse(
        channel_id=channel_id,
        previous_last_viewed_at=member.last_viewed_at_ms,
    )


@router.post(
    "/unread/threads/{thread_id}/read",
    response_model=ThreadReadResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("30/minute")
async def mm_unread_thread_read(
    request: Request,
    thread_id: MmIdPath,
    body: ThreadReadRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> ThreadReadResponse:
    """Move a thread's read cursor to the timestamp of the newest reply you saw.

    The same bounded write as the channel one, and it answers with the cursor's
    previous position for undo. `channel_id` names the thread's channel, checked
    against your memberships first and then against the thread itself.

    400 when the thread is not in that channel or the account is in no team
    (Mattermost scopes thread reads by team), 401 when the linked token no longer
    works, 404 when the account is not yours or you are not in that channel, 422
    on an id that is not a Mattermost id, 502 when Mattermost cannot be reached.

    Rate limit: 30/minute."""
    client = await get_mm_client_for_card(session, settings, user.id, body.account_id)
    async with map_mm_errors():
        my_id = await my_mm_id(client)
        memberships = await membership_map(client)
        require_member(memberships, body.channel_id)

        team_id = await _thread_team(client, thread_id, body.channel_id)
        threads, _total = await client.list_unread_threads(my_id, team_id)
        previous = _thread_cursor(threads, thread_id)
        await client.mark_thread_read(my_id, team_id, thread_id, body.timestamp)

    return ThreadReadResponse(previous_last_viewed_at=previous)


@router.put(
    "/unread/threads/{thread_id}/following",
    response_model=ThreadFollowResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("30/minute")
async def mm_unread_thread_following(
    request: Request,
    thread_id: MmIdPath,
    body: ThreadFollowRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> ThreadFollowResponse:
    """Follow or unfollow a thread, as Mattermost's own Follow button does.

    A followed thread is listed as unread again once a reply arrives. Following
    marks the replies already there read, so it never adds unread messages at
    once. `channel_id` names the thread's channel, checked against
    your memberships first and then against the thread itself.

    400 when the thread is not in that channel or the account is in no team,
    401 when the linked token no longer works, 404 when the account is not
    yours or you are not in that channel, 422 on an id that is not a Mattermost
    id, 502 when Mattermost cannot be reached, 503 in read-only mode.

    Rate limit: 30/minute."""
    refuse_dry_run(settings)
    client = await get_mm_client_for_card(session, settings, user.id, body.account_id)
    async with map_mm_errors():
        my_id = await my_mm_id(client)
        memberships = await membership_map(client)
        require_member(memberships, body.channel_id)

        team_id = await _thread_team(client, thread_id, body.channel_id)
        await client.set_thread_following(my_id, team_id, thread_id, following=body.following)

    return ThreadFollowResponse(thread_id=thread_id, following=body.following)


@router.put(
    "/unread/channels/{channel_id}/auto-follow-threads",
    response_model=AutoFollowThreadsResponse,
    responses=RATE_LIMITED,
)
@limiter.limit("30/minute")
async def mm_unread_channel_auto_follow(
    request: Request,
    channel_id: MmIdPath,
    body: AutoFollowThreadsRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> AutoFollowThreadsResponse:
    """Switch Mattermost's "follow every new thread in this channel" setting.

    It is the channel's own notification setting in Mattermost, so every
    client sees the change. Mattermost applies it from the next post in a
    thread on: a thread nobody answers again stays unfollowed.

    401 when the linked token no longer works, 404 when the account is not
    yours or you are not in this channel, 422 on an id that is not a Mattermost
    id, 502 when Mattermost cannot be reached, 503 in read-only mode.

    Rate limit: 30/minute."""
    refuse_dry_run(settings)
    client = await get_mm_client_for_card(session, settings, user.id, body.account_id)
    async with map_mm_errors():
        my_id = await my_mm_id(client)
        memberships = await membership_map(client)
        require_member(memberships, channel_id)

        await client.set_channel_auto_follow_threads(my_id, channel_id, enabled=body.enabled)

    return AutoFollowThreadsResponse(channel_id=channel_id, enabled=body.enabled)


async def _thread_team(client: MattermostClient, thread_id: str, channel_id: str) -> str:
    """The team a thread write goes to, once the thread is proven to be one.

    The sibling posts endpoint refuses a thread from another channel; a write
    holds the same line rather than trusting the claimed channel. A reply's id
    is refused too: Mattermost would keep a membership row for it that no
    thread listing ever returns. 400 on either, and when the account is in no
    team (Mattermost scopes thread writes by team).
    """
    root = await client.get_post(thread_id)
    if as_str(root.get("channel_id")) != channel_id or as_str(root.get("root_id")):
        raise HTTPException(status_code=400, detail="thread is not in this channel")
    team_id = await _team_for_channel(client, channel_id)
    if not team_id:
        raise HTTPException(status_code=400, detail="no team for this account")
    return team_id


async def _any_team(client: MattermostClient) -> str:
    teams = await client.list_my_teams()
    return teams[0].id if teams else ""


async def _team_for_channel(client: MattermostClient, channel_id: str) -> str:
    """The channel's team. A DM or group channel carries no team, and MM still
    wants one in every thread path; any team the caller is in resolves the
    thread membership row."""
    team_ids = {c.id: c.team_id for c in await _channels(client)}
    return team_ids.get(channel_id, "") or await _any_team(client)


async def _thread_last_viewed(
    client: MattermostClient, my_id: str, thread_id: str, channel_id: str
) -> int | None:
    """A thread's own read cursor, or None when the unread list does not carry
    it. `ThreadMembership.LastViewed` is a different number from the channel's
    `last_viewed_at` and the two move independently."""
    team_id = await _team_for_channel(client, channel_id)
    if not team_id:
        return None
    threads, _total = await client.list_unread_threads(my_id, team_id)
    summary = next((t for t in threads if t.id == thread_id), None)
    return summary.last_viewed_at_ms if summary else None


def _thread_cursor(threads: Iterable[MMThreadSummary], thread_id: str) -> int:
    """The stored cursor, or 0 for a thread the unread list does not carry -
    0 is a valid undo target, since it is where a never-viewed thread sits."""
    return {t.id: t.last_viewed_at_ms for t in threads}.get(thread_id, 0)
