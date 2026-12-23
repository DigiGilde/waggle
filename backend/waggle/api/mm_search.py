"""Search the messages of one linked Mattermost server.

Read-only towards Mattermost. The search terms are the user's own business:
they arrive in the body, go to Mattermost, and end up in no log line or
exception text. Neither do the other forms of the words, which are made from
them (`search_widening`).
"""

from __future__ import annotations

import asyncio
import contextlib
import re
import uuid
from collections.abc import AsyncGenerator, Callable
from datetime import UTC, date, datetime, timedelta
from time import monotonic
from typing import Annotated, Any, NamedTuple

import httpx
import structlog
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..coercion import as_int, as_str
from ..config import Settings
from ..integrations import MattermostTokenInvalidError
from ..integrations.mattermost import (
    MattermostClient,
    MattermostError,
    MMChannel,
    MMChannelMembership,
    user_display_name,
)
from ..models import Card, User
from ..models.base import utcnow
from ..models.card import CardSource
from ..schemas.mm_search import SearchRequest, SearchResponse
from ..search_widening import AS_TYPED, Answer, combine, plan
from ..services.mm_targets_service import GroupBrief, get_group_briefs
from .auth import limiter
from .deps import db_session, get_mm_client_for_card, require_user, settings_dep
from .mm_channels import _blank_header, _channel_type
from .mm_context import ordered_posts
from .mm_shared import dm_other, map_mm_errors, membership_map, require_member
from .mm_thread import collect_user_ids, current_user_payload, shape_messages
from .rate_limits import RATE_LIMITED

router = APIRouter(prefix="/mm", tags=["mattermost"])
log = structlog.get_logger(__name__)

# Mattermost answers the newest 100 hits and has no second page.
_MM_SEARCH_CAP = 100
_MAX_SINGLE_FETCHES = 5
_MAX_GROUP_LOOKUPS = 5
_HEALTHY_FOR = 600.0

# A username goes into the query as a modifier, so nothing that could end the
# word may be in it. A user from a connected server has a colon in it.
_USERNAME_RE = re.compile(r"[a-z0-9._:-]+")

# Mattermost's search flags (`searchFlags` in its search params parser), each
# with nothing behind the colon, at the end of what was typed.
_TRAILING_FLAGS_RE = re.compile(
    r"(?:(?:^|\s+)-?(?:from|channel|in|before|after|on|ext):)+$", re.IGNORECASE
)

# `in:` or `channel:` with a channel's name behind it. A quoted phrase is
# matched only to be left alone.
_IN_NAME_RE = re.compile(
    r'"[^"]*"|(?<!\S)(-?)(?:in|channel):\s*([a-z0-9][a-z0-9_-]*)(?!\S)', re.IGNORECASE
)

# Any flag with the value Mattermost reads for it: the rest of the word or, when
# nothing follows the colon, the next word or phrase. A minus right before a
# quote belongs to that phrase, not to the word it is glued to. A quoted phrase
# is matched only to be left alone.
_TYPED_FLAG_RE = re.compile(
    r'"[^"]*"|(?<!\S)(-?)(from|channel|in|before|after|on|ext):\s*'
    r'(?:-?"[^"]*"|(?:(?!-")\S)(?:(?!-")[^\s"])*)\s*',
    re.IGNORECASE,
)

# (user id, account id) -> when Mattermost last found anything for them.
_SEARCH_SEEN_WORKING: dict[tuple[uuid.UUID, uuid.UUID], float] = {}


def reset_search_health() -> None:
    """Forget which accounts were seen to find something. For tests."""
    _SEARCH_SEEN_WORKING.clear()


class _Asked(NamedTuple):
    answer: Answer
    # Mattermost answered no hit at all.
    empty: bool = False
    # The rest of the cursor's day was passed over.
    skipped: bool = False


def _hit_count(page: dict[str, Any]) -> int:
    order = page.get("order")
    return len(order) if isinstance(order, list) else 0


def _too_many_requests() -> HTTPException:
    return HTTPException(
        status_code=503,
        detail="Mattermost krijgt nu te veel verzoeken. Probeer het over een minuut opnieuw.",
    )


@contextlib.asynccontextmanager
async def _map_rate_limit() -> AsyncGenerator[None]:
    """Answer a 429 as `_ask` does, whichever Mattermost call it hits."""
    try:
        yield
    except (MattermostError, httpx.HTTPStatusError) as e:
        status = e.response.status_code if isinstance(e, httpx.HTTPStatusError) else e.status_code
        if status != 429:
            raise
        raise _too_many_requests() from None


async def _ask(
    client: MattermostClient,
    terms: str,
    body: SearchRequest,
    *,
    include_archived: bool,
    any_word: bool = False,
) -> dict[str, Any]:
    # `from None` throughout: a chained cause would carry the request, and with
    # it the terms, into a traceback.
    try:
        return await client.search_posts(
            terms,
            time_zone_offset=body.time_zone_offset,
            include_deleted_channels=include_archived,
            **({"is_or_search": True} if any_word else {}),
        )
    except MattermostTokenInvalidError:
        raise
    except MattermostError as e:
        if e.status_code == 429:
            raise _too_many_requests() from None
        raise HTTPException(status_code=502, detail="Mattermost kon niet zoeken.") from None
    except httpx.TimeoutException:
        raise HTTPException(status_code=502, detail="Mattermost reageerde niet op tijd.") from None


async def _usernames(client: MattermostClient, body: SearchRequest, my_username: str) -> list[str]:
    ids = list(dict.fromkeys(body.from_user_ids))
    users = await client.get_users_by_ids(ids) if ids else {}
    names = [as_str(users.get(uid, {}).get("username")) for uid in ids]
    if body.only_mine:
        names.append(my_username)
    if not all(_USERNAME_RE.fullmatch(name) for name in names):
        raise HTTPException(status_code=404, detail="person not found")
    return list(dict.fromkeys(names))


async def _channel_names_to_ids(
    client: MattermostClient,
    typed: str,
    memberships: dict[str, MMChannelMembership],
    *,
    include_archived: bool,
) -> str:
    """Mattermost looks a channel up by its name inside one team only, and this
    search covers every team: put the ids of the caller's channels of that name
    where a name was typed. A name no channel has stays, and finds nothing."""
    names = {m[2].lower() for m in _IN_NAME_RE.finditer(typed) if m[2]} - memberships.keys()
    if not names:
        return typed
    by_name: dict[str, list[str]] = {}
    for channel in await client.list_my_channels(include_deleted=include_archived):
        if channel.name in names:
            by_name.setdefault(channel.name, []).append(channel.id)

    def ids(m: re.Match[str]) -> str:
        found = by_name.get((m[2] or "").lower())
        return " ".join(f"{m[1]}in:{cid}" for cid in found) if found else m[0]

    return _IN_NAME_RE.sub(ids, typed)


def _without_replaced(body: SearchRequest) -> str:
    """The terms without the typed modifiers a chosen filter takes the place of."""
    replaced: set[str] = set()
    if body.date_from or body.date_to:
        replaced.add("on")
    if body.channel_ids:
        replaced |= {"in", "channel"}
    if body.from_user_ids or body.only_mine:
        replaced.add("from")

    def keep(m: re.Match[str]) -> str:
        return "" if m[1] == "" and m[2].lower() in replaced else m[0]

    return _TYPED_FLAG_RE.sub(keep, body.terms).rstrip()


def _typed(body: SearchRequest) -> str:
    """The terms that can stand in front of a filter. A flag typed without a
    value takes the next word as its value, and that word would be the first
    filter."""
    return _TRAILING_FLAGS_RE.sub("", _without_replaced(body))


def _build_terms(
    body: SearchRequest, usernames: list[str], before: date | None, any_of: str | None = None
) -> str:
    """The query in Mattermost's own syntax.

    `after:` and `before:` exclude the day they name. Ours come behind the
    user's own words, because Mattermost lets the last of each win. That does
    not hold for `on:`, which switches both off, nor for `in:` and `from:`, of
    which several mean any: those go when a filter of their kind is chosen.

    `any_of` stands in for the typed terms: one word with its forms, and the
    typed flags behind them.
    """
    filters = [f"from:{name}" for name in usernames]
    filters += [f"in:{cid}" for cid in dict.fromkeys(body.channel_ids)]
    if body.date_from:
        filters.append(f"after:{body.date_from - timedelta(days=1)}")
    if before:
        filters.append(f"before:{before}")
    terms = any_of or (_typed(body) if filters else body.terms)
    return " ".join([terms, *filters] if terms else filters)


async def _search_newest(
    client: MattermostClient, body: SearchRequest, terms: str, *, any_word: bool
) -> _Asked:
    page = await _ask(
        client, terms, body, include_archived=body.include_archived, any_word=any_word
    )
    found = _hit_count(page)
    return _Asked(Answer(ordered_posts(page), found >= _MM_SEARCH_CAP), empty=not found)


async def _search_is_broken(
    client: MattermostClient, body: SearchRequest, health_key: tuple[uuid.UUID, uuid.UUID]
) -> bool:
    """Whether Mattermost finds nothing at all. Asked after an empty answer,
    unless search was seen working a moment ago."""
    seen = _SEARCH_SEEN_WORKING.get(health_key)
    if seen is not None and monotonic() - seen < _HEALTHY_FOR:
        return False
    # Mattermost reports a failed query as an empty answer. This one matches
    # every message the caller can see, so empty means broken.
    today = (utcnow() + timedelta(seconds=body.time_zone_offset)).date()
    control = await _ask(client, f"before:{today + timedelta(days=1)}", body, include_archived=True)
    if not _hit_count(control):
        return True
    _SEARCH_SEEN_WORKING[health_key] = monotonic()
    return False


async def _search_older(
    client: MattermostClient,
    body: SearchRequest,
    terms_before: Callable[[date], str],
    older_than_ms: int,
    older_than_day: date,
    *,
    any_word: bool,
) -> _Asked:
    """What one query holds that is older than the cursor."""

    async def ask(limit: date) -> Answer:
        page = await _ask(
            client,
            terms_before(limit),
            body,
            include_archived=body.include_archived,
            any_word=any_word,
        )
        kept = [
            (pid, p) for pid, p in ordered_posts(page) if as_int(p.get("create_at")) < older_than_ms
        ]
        return Answer(kept, _hit_count(page) >= _MM_SEARCH_CAP)

    answer = await ask(older_than_day + timedelta(days=1))
    if answer.posts or not answer.capped:
        return _Asked(answer)
    answer = await ask(older_than_day)
    # An `on:` typed by the user makes Mattermost ignore `before:`, so the same
    # hits come back. Claiming more would have the client ask forever.
    return _Asked(Answer(answer.posts, answer.capped and bool(answer.posts)), skipped=True)


async def _describe_channels(
    client: MattermostClient, channel_ids: list[str], *, include_archived: bool
) -> dict[str, tuple[MMChannel, str, str]]:
    """Channel, team display name and team slug, for what Mattermost describes."""
    resolved = await client.get_channels_with_team_names(
        channel_ids, max_single_fetches=_MAX_SINGLE_FETCHES, include_archived=include_archived
    )
    return {
        cid: (
            channel,
            team_display_name,
            # The lookup above cached the team, so the slug costs no call.
            await client.get_team_slug(channel.team_id) if team_display_name else "",
        )
        for cid, (channel, team_display_name) in resolved.items()
    }


def _header(
    channel: MMChannel,
    team_display_name: str,
    team_slug: str,
    *,
    my_id: str,
    users: dict[str, dict[str, Any]],
    group: GroupBrief | None,
) -> dict[str, Any]:
    """`mm_channels._header` for a channel whose people are already looked up."""
    name = channel.display_name
    participants: list[str] = []
    if channel.type == "D":
        other = dm_other(channel.name, my_id)
        name = user_display_name(users.get(other)) or name or "Direct bericht"
        participants = [other] if other else []
    elif channel.type == "G":
        name = (group.label if group else "") or name or "Groepsgesprek"
        participants = list(group.participant_ids) if group else []
    return {
        "channel_id": channel.id,
        "channel_type": _channel_type(channel.type),
        "display_name": name,
        "participant_ids": participants,
        "team_id": channel.team_id or None,
        "team_display_name": team_display_name or None,
        "team_name": team_slug or None,
        "archived": channel.archived,
    }


async def _cards_by_post(
    session: AsyncSession, user_id: uuid.UUID, account_id: uuid.UUID, post_ids: list[str]
) -> dict[str, dict[str, Any]]:
    if not post_ids:
        return {}
    rows = await session.execute(
        select(Card.source_id, Card.id, Card.track, Card.completed_at).where(
            Card.user_id == user_id,
            Card.account_id == account_id,
            Card.source == CardSource.MATTERMOST,
            Card.source_id.in_(post_ids),
        )
    )
    return {
        source_id: {"id": card_id, "track": track, "completed": completed_at is not None}
        for source_id, card_id, track, completed_at in rows
    }


@router.post("/search", response_model=SearchResponse, responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def mm_search(
    request: Request,
    body: SearchRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> dict[str, Any]:
    """Search the messages of every channel and conversation you are in.

    Newest hit first, at most 100 for each query Mattermost is asked. POST, so
    the search terms travel in the body rather than in logged request lines.
    `terms` is Mattermost's own query syntax: whole words that all have to
    match, `"a phrase"`, `-without`, `prefix*`. A channel name typed behind
    `in:` is looked up among your own channels. Narrow it by person
    (`from_user_ids`, `only_mine`), by channel (`channel_ids`) and by day
    (`date_from` to `date_to`, both inclusive, in the zone `time_zone_offset`
    seconds east of UTC). Several people, or several channels, mean any of
    them. The terms may be left out as long as one of those is there. A chosen
    period replaces a typed `on:`, chosen channels a typed `in:` or `channel:`,
    and chosen people a typed `from:`, unless it is negated. `include_archived`
    also searches archived channels.

    A plain word also finds its other Dutch forms ("vergadering" finds
    "vergaderingen") unless `exact_words` is set. A quoted word gets none, and
    a search holding a prefix, a hashtag, a mention, a word with punctuation
    or a negated flag or phrase goes as typed. `exact` on a hit says it holds
    every word as typed, and `also_found` names the other forms the hits of
    this answer were found on, most hits first, at most 8. Next to another
    word, a word Mattermost's English index ignores (been, was, had, over, in)
    gets no forms and does not count for `exact`. The forms cost Mattermost up
    to four searches per request (the terms as typed, and one for each of at
    most three words with its forms), each asked twice at most for older hits,
    plus one control search after an empty answer.

    `older_cursor` is set when Mattermost gave as many hits as it ever does. It
    has no second page: ask again with `older_than` set to that value. No hit
    is older than the cursor: what a query found beyond it comes with the next
    answer. When the day of the cursor has more hits than fit one answer, the
    rest of the day is unreachable: `skipped_rest_of_day` is true and the hits
    start at the day before.

    `channels` describes every channel in `hits`. One Mattermost will not
    describe has an empty name and no team. `card` on a hit is the card you
    already have for that message. `search_unavailable` tells an empty answer
    from a server on which searching finds nothing at all.

    401 when the linked token no longer works, 404 when the account is not
    yours, you are not in one of the channels or one of the people does not
    exist, 422 when there is nothing to search for or a field is malformed, 502
    when Mattermost cannot be reached, does not answer in time or cannot
    search, 503 when Mattermost itself is refusing requests for now.

    Rate limit: 60/minute."""
    client = await get_mm_client_for_card(session, settings, user.id, body.account_id)
    async with map_mm_errors(), _map_rate_limit():
        me = await client.verify_token()
        my_id = as_str(me.id)
        memberships = await membership_map(client)
        for channel_id in body.channel_ids:
            require_member(memberships, channel_id)
        usernames = await _usernames(client, body, as_str(me.username))
        terms = await _channel_names_to_ids(
            client, body.terms, memberships, include_archived=body.include_archived
        )
        body = body.model_copy(update={"terms": terms})

        health_key = (user.id, body.account_id)
        before = body.date_to + timedelta(days=1) if body.date_to else None
        # Made from the same terms on every page, so a cursor is handed back
        # to the queries it came from.
        widening = AS_TYPED if body.exact_words else plan(_typed(body))
        if widening is not AS_TYPED:
            # Mattermost reads a last flag without a value as a word. The plan
            # does not hold it, so the query as typed must not either.
            body = body.model_copy(update={"terms": _typed(body)})
        # None is the search as typed. One word needs no such query.
        queries: list[str | None] = [
            *([] if widening.single else [None]),
            *map(widening.any_of, widening.widened),
        ]

        async def ask(any_of: str | None) -> _Asked:
            any_word = any_of is not None
            if body.older_than is None:
                return await _search_newest(
                    client, body, _build_terms(body, usernames, before, any_of), any_word=any_word
                )
            local = body.older_than.astimezone(UTC) + timedelta(seconds=body.time_zone_offset)
            return await _search_older(
                client,
                body,
                lambda limit: _build_terms(
                    body, usernames, min(before, limit) if before else limit, any_of
                ),
                round(body.older_than.timestamp() * 1000),
                local.date(),
                any_word=any_word,
            )

        asked = await asyncio.gather(*map(ask, queries))
        if any(a.answer.posts for a in asked):
            _SEARCH_SEEN_WORKING[health_key] = monotonic()
        unavailable = (
            body.older_than is None
            and all(a.empty for a in asked)
            and await _search_is_broken(client, body, health_key)
        )
        answers = [a.answer for a in asked]
        found, cursor = combine(
            widening,
            None if widening.single else answers[0],
            answers[len(answers) - len(widening.widened) :],
        )

        posts = [
            (hit.post_id, hit.post)
            for hit in found
            if as_str(hit.post.get("channel_id")) in memberships and not hit.post.get("delete_at")
        ]
        exact = {hit.post_id: hit.exact for hit in found}
        channel_of = {pid: as_str(p.get("channel_id")) for pid, p in posts}
        channel_ids = list(dict.fromkeys(channel_of.values()))

        described: dict[str, tuple[MMChannel, str, str]] = {}
        groups: dict[str, GroupBrief] = {}
        try:
            described = await _describe_channels(
                client, channel_ids, include_archived=body.include_archived
            )
            groups = await get_group_briefs(
                client,
                user.id,
                body.account_id,
                my_id=my_id,
                channel_ids=[
                    cid for cid in channel_ids if cid in described and described[cid][0].type == "G"
                ][:_MAX_GROUP_LOOKUPS],
            )
        except MattermostTokenInvalidError:
            raise
        except Exception as e:  # noqa: BLE001 - a missing name must not cost the hits
            log.warning("mm_search_channels_failed", error=type(e).__name__)

        dm_others = [dm_other(c.name, my_id) for c, _, _ in described.values() if c.type == "D"]
        wanted = [*collect_user_ids((p for _, p in posts), my_id), *filter(None, dm_others)]
        users = await client.get_users_by_ids(list(dict.fromkeys(wanted)))

        # Oldest first in and out, so posts of the same millisecond also end up
        # in Mattermost's order once reversed.
        messages = shape_messages(
            reversed(posts), users=users, my_id=my_id, root_post_id=None, saved_post_id=""
        )
        messages.reverse()

    cards = await _cards_by_post(session, user.id, body.account_id, list(channel_of))

    return {
        "hits": [
            {
                "channel_id": channel_of[m["post_id"]],
                "message": m,
                "card": cards.get(m["post_id"]),
                "exact": exact[m["post_id"]],
            }
            for m in messages
        ],
        "channels": {
            cid: _header(*described[cid], my_id=my_id, users=users, group=groups.get(cid))
            if cid in described
            else _blank_header(cid)
            for cid in channel_ids
        },
        "older_cursor": (
            None
            if cursor is None
            else datetime.fromtimestamp(0, tz=UTC) + timedelta(milliseconds=cursor)
        ),
        "search_unavailable": unavailable,
        "skipped_rest_of_day": any(a.skipped for a in asked),
        "also_found": widening.also_found(as_str(p.get("message")) for _, p in posts),
        "current_user": current_user_payload(users, my_id),
    }
