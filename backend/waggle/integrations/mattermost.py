"""Mattermost API client (async, httpx).

Endpoints based on the Mattermost v4 REST API:
- GET /users/me                                - verify token, user info
- GET /users/{user_id}/preferences/{category}  - list preferences (flagged_post, teams_order)
- POST /posts/ids                              - bulk-fetch posts
- GET /channels/{channel_id}                   - channel metadata
- GET /teams/{team_id}                         - team metadata
- PUT /users/{user_id}/preferences             - write preferences (save)
- POST /users/{user_id}/preferences/delete     - delete preferences (unsave)
- GET /users/me/channel_members                - channel memberships + unread counts
- GET .../channels/{channel_id}/posts/unread   - posts around the first unread
- GET /users/{id}/teams/{team_id}/threads      - unread threads (CRT)
- GET .../channels/categories                  - sidebar categories
- POST .../posts/{post_id}/set_unread          - move the channel read cursor
- PUT .../threads/{thread_id}/read/{timestamp} - move a thread's read cursor
- PUT/DELETE .../threads/{thread_id}/following - follow or unfollow a thread
- PUT/DELETE /users/me/status/custom            - set or clear the custom status
- PUT /channels/{channel_id}/members/{user_id}/notify_props - channel notify props
- GET /emoji                                    - custom emoji
- GET /emoji/name/{name}, GET /emoji/{id}/image - a custom emoji's image
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import re
from collections.abc import AsyncGenerator, Callable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from time import time
from typing import Any, cast

import httpx
import structlog

from ..coercion import as_str
from ..config import MAX_FILE_REFS
from ..mm_ids import MM_ID_RE

log = structlog.get_logger(__name__)


# Our own id on a scheduled post, in its `props`.
POST_MARKER_PROP = "waggle_post_id"

# What the server caps `GET /channels/{id}/posts?since=` at (GetPostsSince).
POSTS_SINCE_LIMIT = 1000


class MattermostError(Exception):
    """A non-401 Mattermost failure. `status_code` carries the upstream HTTP
    status when there was one (None for network/timeout errors), so the runner
    can tell a permanent rejection (400/403/404/413) from a transient one
    (408/429/5xx) without re-parsing the message."""

    def __init__(self, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class MattermostTokenInvalidError(MattermostError):
    pass


class MattermostFileTooLargeError(MattermostError):
    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=413)


class MattermostEmojiNotFoundError(MattermostError):
    """A custom status names an emoji this server does not have."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=400)


@dataclass
class MMUser:
    id: str
    username: str
    display_name: str


@dataclass
class MMFile:
    """Attachment metadata as available in MM post metadata.files[].
    Only fields we use frontend-side - rest is ignored."""

    id: str
    name: str
    mime_type: str
    width: int | None = None
    height: int | None = None
    size: int | None = None
    kind: str = "other"  # 'image' | 'pdf' | 'other'


@dataclass
class MMPost:
    id: str
    channel_id: str
    user_id: str
    message: str
    create_at_ms: int
    root_id: str | None
    files: list[MMFile] = field(default_factory=list)
    # Number of replies in the thread this post is the root of. Root-only in
    # the collapsed-threads window; GET /posts/{id} fills it on a reply too,
    # counting that reply's whole thread.
    reply_count: int = 0
    # Last edit timestamp (ms) from MM. Used by sync to detect message edits
    # for already-imported cards. 0 = never edited or missing from the payload.
    update_at_ms: int = 0


@dataclass(frozen=True)
class MMServerLimits:
    """What the target Mattermost server accepts, straight from its own client config.

    max_file_size is None when the server did not tell us - the caller then falls back
    to Mattermost's own default rather than to a guess of ours.
    """

    max_file_size: int | None
    file_attachments_enabled: bool


@dataclass
class MMChannel:
    id: str
    name: str
    display_name: str
    team_id: str
    type: str  # "O"=open, "P"=private, "D"=direct, "G"=group
    # Readable for its members, closed to posts, edits and reactions.
    archived: bool = False


@dataclass(frozen=True)
class MMCustomEmoji:
    id: str
    name: str


@dataclass(frozen=True)
class MMEmojiImage:
    content: bytes
    content_type: str


@dataclass(frozen=True)
class MMCustomStatus:
    """`expires_at` is None for a status without an end."""

    emoji: str
    text: str
    expires_at: datetime | None = None


@dataclass
class MMTeam:
    id: str
    name: str
    display_name: str


@dataclass
class MMChannelBrief:
    """A channel the current user belongs to, lean enough for the target picker.
    `last_post_at` (ms epoch) drives ordering; `delete_at` > 0 means archived
    (filtered out). team_id is empty for D/G channels; the denormalised names
    are MM plain text (interpolate `{{ }}` only, never markdown or into an
    attribute)."""

    id: str
    type: str  # O|P|D|G
    display_name: str
    name: str
    team_id: str
    last_post_at: int = 0
    delete_at: int = 0
    total_msg_count: int = 0
    total_msg_count_root: int = 0


@dataclass(frozen=True)
class MMChannelMembership:
    """A channel_member row for the current user, GET /users/me/channel_members."""

    channel_id: str
    msg_count: int
    msg_count_root: int
    mention_count: int
    mention_count_root: int
    last_viewed_at_ms: int
    muted: bool  # notify_props.mark_unread == "mention"
    auto_follow_threads: bool = False  # notify_props.channel_auto_follow_threads == "on"


@dataclass(frozen=True)
class MMThreadSummary:
    id: str  # the root post id
    reply_count: int
    last_reply_at_ms: int
    last_viewed_at_ms: int
    unread_replies: int
    unread_mentions: int
    is_urgent: bool
    channel_id: str  # from the embedded post


@dataclass(frozen=True)
class MMSidebarCategory:
    id: str
    type: str  # channels | custom | direct_messages | favorites
    display_name: str
    muted: bool
    channel_ids: tuple[str, ...]
    team_id: str = ""
    sorting: str = ""  # "" (default) | alpha | recent | manual
    collapsed: bool = False


# Process-level, because build_mm_client hands every request a fresh client.
# Keyed on (account, server, id): the server because two linked Mattermost
# servers hand out ids of the same shape, and the account because a shared key
# would serve a private channel's name to a non-member that passed the id. The
# account part is an HMAC of the token the entry was fetched with.
_CHANNEL_CACHE: dict[tuple[str, str, str], tuple[MMChannel, float]] = {}
# (slug, display_name): the slug builds URLs, the display name is what a user reads.
_TEAM_CACHE: dict[tuple[str, str, str], tuple[tuple[str, str], float]] = {}

# The TTL alone never evicts, so bound the size too. Clear-all, not LRU: the
# refill is two calls.
_CACHE_MAX_ENTRIES = 20_000

# Mattermost's own maximum per_page for channel_members; the cap bounds the walk
# on a server that serves a full page forever.
_MEMBERSHIP_PAGE = 200
_MEMBERSHIP_MAX_PAGES = 50


# The planned-status service holds a transaction open during these calls, so
# next to httpx's timeout per read there is one for the whole call.
_STATUS_TIMEOUT = 10.0
_STATUS_DEADLINE = 20.0

# What Mattermost answers with ServiceSettings.EnableCustomEmoji off, on the
# list, by-name and image routes alike (api4/emoji.go).
_CUSTOM_EMOJI_DISABLED = 501
_CUSTOM_EMOJI_NAME_RE = re.compile(r"^[A-Za-z0-9_+-]{1,64}$")
_CUSTOM_EMOJI_ID_RE = re.compile(r"^[A-Za-z0-9]{1,32}$")

# A server's whole custom emoji list as name -> id, per account: the same key
# as _CHANNEL_CACHE without the id. A dict, so the image proxy can add an emoji
# it resolved by name.
_CUSTOM_EMOJI_CACHE: dict[tuple[str, str], tuple[dict[str, str], float]] = {}
# One fill per key at a time: a second miss waits and then reads the cache.
_CUSTOM_EMOJI_LOCKS: dict[tuple[str, str], asyncio.Lock] = {}
_CUSTOM_EMOJI_TTL = 600.0
# Mattermost's PerPageMaximum; the cap bounds the walk and the entry size.
_CUSTOM_EMOJI_PAGE = 200
_CUSTOM_EMOJI_MAX = 2000
_CUSTOM_EMOJI_MAX_ACCOUNTS = 1000


def parse_custom_status(raw: object, now: datetime) -> MMCustomStatus | None:
    """The status in a user's `props.customStatus`, or None when there is none.

    Mattermost stores it as a JSON string and leaves an expired one in place:
    hiding it is up to the client. No end is Go's zero time, year 1.
    """
    if not isinstance(raw, str) or not raw:
        return None
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    emoji, text = as_str(data.get("emoji")), as_str(data.get("text"))
    if not emoji and not text:
        return None
    expires_at: datetime | None = None
    with contextlib.suppress(ValueError):
        expires_at = datetime.fromisoformat(as_str(data.get("expires_at")))
    if expires_at is not None:
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=UTC)
        if expires_at.year <= 1:
            expires_at = None
        elif expires_at <= now:
            return None
    return MMCustomStatus(emoji=emoji, text=text, expires_at=expires_at)


def _parse_custom_emoji(raw: object) -> list[MMCustomEmoji]:
    out: list[MMCustomEmoji] = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        emoji_id, name = item.get("id"), item.get("name")
        if (
            isinstance(emoji_id, str)
            and isinstance(name, str)
            and _CUSTOM_EMOJI_ID_RE.fullmatch(emoji_id)
            and _CUSTOM_EMOJI_NAME_RE.fullmatch(name)
        ):
            out.append(MMCustomEmoji(id=emoji_id, name=name))
    return out


def reset_channel_caches() -> None:
    """Drop the cached channel/team labels. Tests need it - the cache outlives
    them and they would inherit each other's answers."""
    _CHANNEL_CACHE.clear()
    _TEAM_CACHE.clear()


def reset_custom_emoji_cache() -> None:
    """Drop the cached custom emoji lists, and their locks: a lock binds to the
    event loop it was first contended on, and every test has its own."""
    _CUSTOM_EMOJI_CACHE.clear()
    _CUSTOM_EMOJI_LOCKS.clear()


# Set by devtools.mattermost_dev, from create_app, when WAGGLE_DEV_MM_MOCK is
# on - nothing in this package names that module. Process-wide and sticky: it
# outlives the app that installed it until someone passes None.
_client_factory: Callable[..., MattermostClient] | None = None


def set_client_factory(factory: Callable[..., MattermostClient] | None) -> None:
    """Build every client from `factory` rather than from an account's token."""
    global _client_factory
    _client_factory = factory


def client_factory() -> Callable[..., MattermostClient] | None:
    return _client_factory


@dataclass
class MMUserShort:
    id: str
    username: str
    display_name: str
    # MM `last_picture_update` (ms epoch). 0 = never updated / missing.
    last_picture_update: int = 0


@dataclass
class MMUserAutocomplete:
    id: str
    username: str
    display_name: str
    # MM `last_picture_update` (ms epoch). 0 = never updated / missing. Used
    # as an avatar cache-busting version on the proxy URL (`?v=`).
    last_picture_update: int = 0
    # Free-text job title from the MM profile. Already present in the
    # members/search payload, so no extra per-user call is needed for the
    # mention profile-card.
    position: str = ""


def user_display_name(user: dict[str, Any] | None) -> str:
    """The name Mattermost itself shows for a user: full name, else nickname,
    else username. A user with only a nickname must not fall through to the
    bare username in one view and the nickname in another."""
    if not user:
        return ""
    first = as_str(user.get("first_name")).strip()
    last = as_str(user.get("last_name")).strip()
    full = f"{first} {last}".strip()
    return full or as_str(user.get("nickname")).strip() or as_str(user.get("username"))


def user_avatar_version(user: dict[str, Any] | None) -> int:
    """MM `last_picture_update` (ms epoch), used as the avatar cache-buster."""
    if not user:
        return 0
    lpu = user.get("last_picture_update")
    return int(lpu) if isinstance(lpu, int) else 0


def _parse_channel_brief(item: object) -> MMChannelBrief | None:
    """Parse one MM channel dict into MMChannelBrief; None if malformed/idless."""
    if not isinstance(item, dict):
        return None
    # See _parse_mm_users for why the cast stays.
    c = cast("dict[str, Any]", item)
    cid = c.get("id")
    if not isinstance(cid, str) or not cid:
        return None
    return MMChannelBrief(
        id=cid,
        type=c.get("type", "O"),
        display_name=c.get("display_name", ""),
        name=c.get("name", ""),
        team_id=c.get("team_id") or "",
        last_post_at=int(c.get("last_post_at") or 0),
        delete_at=int(c.get("delete_at") or 0),
        total_msg_count=int(c.get("total_msg_count") or 0),
        total_msg_count_root=int(c.get("total_msg_count_root") or 0),
    )


def _parse_thread_summary(item: object) -> MMThreadSummary | None:
    """Parse one MM ThreadResponse dict into MMThreadSummary; None if malformed/idless."""
    if not isinstance(item, dict):
        return None
    t = cast("dict[str, Any]", item)
    tid = t.get("id")
    if not isinstance(tid, str) or not tid:
        return None
    post = t.get("post")
    channel_id = post.get("channel_id", "") if isinstance(post, dict) else ""
    return MMThreadSummary(
        id=tid,
        reply_count=int(t.get("reply_count") or 0),
        last_reply_at_ms=int(t.get("last_reply_at") or 0),
        last_viewed_at_ms=int(t.get("last_viewed_at") or 0),
        unread_replies=int(t.get("unread_replies") or 0),
        unread_mentions=int(t.get("unread_mentions") or 0),
        is_urgent=bool(t.get("is_urgent") or False),
        channel_id=channel_id,
    )


def _parse_sidebar_category(item: object, team_id: str) -> MMSidebarCategory | None:
    """Parse one MM SidebarCategoryWithChannels dict; None if malformed/idless."""
    if not isinstance(item, dict):
        return None
    c = cast("dict[str, Any]", item)
    cid = c.get("id")
    if not isinstance(cid, str) or not cid:
        return None
    channel_ids = c.get("channel_ids")
    ids = (
        tuple(x for x in channel_ids if isinstance(x, str)) if isinstance(channel_ids, list) else ()
    )
    return MMSidebarCategory(
        id=cid,
        type=as_str(c.get("type")),
        display_name=as_str(c.get("display_name")),
        muted=bool(c.get("muted") or False),
        channel_ids=ids,
        team_id=team_id,
        sorting=as_str(c.get("sorting")),
        collapsed=bool(c.get("collapsed") or False),
    )


def _parse_mm_users(raw: object) -> list[MMUserAutocomplete]:
    """Parse a list of MM user dicts into MMUserAutocomplete, skipping
    malformed/idless entries. Shared by autocomplete_users (the `users`
    bucket) and list_channel_members (the `/users?in_channel=` array)."""
    if not isinstance(raw, list):
        return []
    out: list[MMUserAutocomplete] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        # ty narrows `isinstance(item, dict)` to dict[Never, Never]; the cast
        # restores key/value types so `.get(...)` type-checks. Do not drop it.
        u = cast("dict[str, Any]", item)
        uid = u.get("id")
        if not isinstance(uid, str) or not uid:
            continue
        out.append(
            MMUserAutocomplete(
                id=uid,
                username=as_str(u.get("username")),
                display_name=user_display_name(u),
                last_picture_update=user_avatar_version(u),
                position=(u.get("position") or "").strip(),
            )
        )
    return out


@dataclass
class MMFileUploaded:
    """Subset of the MM POST /files response used for upload tracking."""

    id: str
    name: str
    mime_type: str
    size: int | None = None


class MattermostClient:
    def __init__(
        self, base_url: str, token: str, *, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self._token = token
        # Tenant part of the label-cache key; see _CHANNEL_CACHE.
        from ..config import get_settings
        from ..crypto import cache_scope

        self._cache_scope = cache_scope(token, get_settings().secret_key.get_secret_value())
        self._transport = transport
        self._user_cache: dict[str, tuple[MMUserShort, float]] = {}
        self._first_team_slug: str | None = None
        self._first_team_fetched_at: float = 0.0

    def _client(self, timeout: float = 30.0) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=self.base_url,
            headers={
                "Authorization": f"Bearer {self._token}",
                "Accept": "application/json",
            },
            timeout=timeout,
            transport=self._transport,
        )

    async def verify_token(self) -> MMUser:
        async with self._client() as client:
            r = await client.get("/users/me")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            r.raise_for_status()
            data = r.json()
            return MMUser(
                id=data["id"],
                username=data.get("username", ""),
                display_name=user_display_name(data),
            )

    async def get_client_config(self) -> MMServerLimits:
        """The server's own file limits, from GET /config/client?format=old.

        Mattermost hands these to every logged-in client (server/config/client.go,
        GenerateClientConfig), so there is no reason for us to hardcode them - and every
        reason not to: FileSettings.MaxFileSize is server configuration, admins move it,
        and MM itself raised its default from 50 to 100 MB. Two constants in this repo
        disagreed for exactly that reason.

        Values come back as strings; the caller gets them parsed.
        """
        async with self._client() as client:
            r = await client.get("/config/client", params={"format": "old"})
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            r.raise_for_status()
            data = r.json()

        raw_size = data.get("MaxFileSize")
        max_file_size: int | None = None
        if raw_size is not None:
            with contextlib.suppress(TypeError, ValueError):
                max_file_size = int(raw_size)

        return MMServerLimits(
            max_file_size=max_file_size,
            file_attachments_enabled=str(data.get("EnableFileAttachments", "true")).lower()
            != "false",
        )

    @contextlib.asynccontextmanager
    async def _status_client(self) -> AsyncGenerator[httpx.AsyncClient]:
        try:
            async with (
                asyncio.timeout(_STATUS_DEADLINE),
                self._client(timeout=_STATUS_TIMEOUT) as client,
            ):
                yield client
        except TimeoutError as exc:
            raise httpx.ReadTimeout("status call took too long") from exc

    async def get_custom_status(self) -> MMCustomStatus | None:
        """The caller's own custom status, as GET /users/me carries it."""
        async with self._status_client() as client:
            r = await client.get("/users/me")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                raise MattermostError(
                    f"get custom status failed: HTTP {r.status_code}", status_code=r.status_code
                )
            try:
                data = r.json()
            except ValueError:
                # A proxy's maintenance page comes with a 200 too.
                raise MattermostError("get custom status failed: not JSON") from None
        props = data.get("props") if isinstance(data, dict) else None
        raw = props.get("customStatus") if isinstance(props, dict) else None
        return parse_custom_status(raw, datetime.now(UTC))

    async def set_custom_status(self, emoji: str, text: str) -> None:
        """Set the caller's custom status, without an end (PUT /users/me/status/custom).

        Mattermost shows an end to everyone who opens the status. It cuts the
        text off at 100 characters without saying so.
        """
        body = {"emoji": emoji, "text": text}
        async with self._status_client() as client:
            r = await client.put("/users/me/status/custom", json=body)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code == 400 and _error_id(r).endswith(".emoji_not_found"):
                raise MattermostEmojiNotFoundError("set custom status failed: HTTP 400")
            if r.status_code >= 400:
                raise MattermostError(
                    f"set custom status failed: HTTP {r.status_code}", status_code=r.status_code
                )

    async def clear_custom_status(self) -> None:
        """Clear the caller's custom status. Clearing nothing is a success too."""
        async with self._status_client() as client:
            r = await client.delete("/users/me/status/custom")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                raise MattermostError(
                    f"clear custom status failed: HTTP {r.status_code}", status_code=r.status_code
                )

    async def list_flagged_post_ids(self, user_id: str) -> list[str]:
        # MM v4: GET /users/{user_id}/preferences/{category} - no /category/ in the path.
        async with self._client() as client:
            r = await client.get(f"/users/{user_id}/preferences/flagged_post")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            r.raise_for_status()
            prefs = r.json() or []
            return [p["name"] for p in prefs if p.get("category") == "flagged_post"]

    async def get_posts_bulk(self, post_ids: list[str]) -> dict[str, MMPost]:
        if not post_ids:
            return {}
        async with self._client() as client:
            r = await client.post("/posts/ids", json=post_ids)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            r.raise_for_status()
            data = r.json() or {}
            # MM v4 /posts/ids returns a flat array of Post objects (max 1000
            # ids; unreadable posts silently omitted). Some forks answered a
            # PostList {"order": [...], "posts": {id: post}} - support both.
            if isinstance(data, dict):
                posts_map = data.get("posts") or {}
                iterable = list(posts_map.values())
            elif isinstance(data, list):
                iterable = data
            else:
                iterable = []
            return {
                p["id"]: MMPost(
                    id=p["id"],
                    channel_id=p["channel_id"],
                    user_id=p["user_id"],
                    message=post_text(p),
                    create_at_ms=p.get("create_at", 0),
                    root_id=p.get("root_id") or None,
                    files=_extract_files(p),
                    reply_count=int(p.get("reply_count") or 0),
                    update_at_ms=int(p.get("update_at") or 0),
                )
                for p in iterable
            }

    async def get_thread(self, post_id: str) -> dict[str, Any]:
        """Fetch the full thread for `post_id`.

        Returns the raw MM-PostList: `{"order": [ids], "posts": {id: {...}}}`.
        Root and replies are both in `posts`; `order` reflects MM's own
        ordering (not necessarily chronological, which is why we sort
        server-side on `create_at` ms when building the API response).
        """
        async with self._client() as client:
            r = await client.get(f"/posts/{post_id}/thread")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            r.raise_for_status()
            data = r.json()
            if not isinstance(data, dict):
                return {"order": [], "posts": {}}
            return data

    async def get_post(self, post_id: str) -> dict[str, Any]:
        """Fetch a single post as the raw MM dict, or `{}` when it is gone.

        Carries `metadata.reactions` / `metadata.files` like the thread fetch.
        """
        async with self._client() as client:
            r = await client.get(f"/posts/{post_id}")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code == 404:
                return {}
            r.raise_for_status()
            data = r.json()
            return data if isinstance(data, dict) else {}

    async def get_channel_posts(
        self,
        channel_id: str,
        *,
        before: str | None = None,
        after: str | None = None,
        per_page: int = 5,
        collapsed_threads: bool = True,
    ) -> dict[str, Any]:
        """Fetch a page of channel posts around `before`/`after`, exclusive,
        or the newest page when neither is given.

        `collapsedThreads` keeps thread replies out of the window and
        `skipFetchThreads` keeps their siblings out of the `posts` map; without
        both, a five-post window can return entire neighbouring threads.
        """
        params: dict[str, str] = {"per_page": str(per_page), "skipFetchThreads": "true"}
        if collapsed_threads:
            params["collapsedThreads"] = "true"
        if before:
            params["before"] = before
        if after:
            params["after"] = after
        async with self._client() as client:
            r = await client.get(f"/channels/{channel_id}/posts", params=params)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            r.raise_for_status()
            data = r.json()
            if not isinstance(data, dict):
                return {"order": [], "posts": {}}
            return data

    async def search_posts(
        self,
        terms: str,
        *,
        is_or_search: bool = False,
        time_zone_offset: int = 0,
        include_deleted_channels: bool = True,
    ) -> dict[str, Any]:
        """Search the posts of every channel the user is in, across all teams.

        PostList: `{"order": [...newest first], "posts": {...}}`, at most the
        newest 100. Mattermost has no second page here, and answers a query it
        could not run with an empty list rather than an error.
        """
        # Shorter than Mattermost's own 30-second query timeout, which it
        # reports as an empty list.
        async with self._client(timeout=15.0) as client:
            r = await client.post(
                "/posts/search",
                json={
                    "terms": terms,
                    "is_or_search": is_or_search,
                    "time_zone_offset": time_zone_offset,
                    "include_deleted_channels": include_deleted_channels,
                },
            )
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                raise MattermostError(
                    f"post search failed: HTTP {r.status_code}", status_code=r.status_code
                )
            try:
                data = r.json()
            except ValueError:
                data = None
            return data if isinstance(data, dict) else {"order": [], "posts": {}}

    async def get_users_by_ids(self, user_ids: list[str]) -> dict[str, dict[str, Any]]:
        """Bulk-fetch user info for `user_ids` via POST /users/ids.

        Returns a mapping `{user_id: {username, first_name, last_name, ...}}`.
        Unknown IDs are simply omitted from the response.
        """
        if not user_ids:
            return {}
        async with self._client() as client:
            r = await client.post("/users/ids", json=user_ids)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            r.raise_for_status()
            data = r.json() or []
            if not isinstance(data, list):
                return {}
            out: dict[str, dict[str, Any]] = {}
            for u in data:
                if not isinstance(u, dict):
                    continue
                uid = u.get("id")
                if isinstance(uid, str) and uid:
                    out[uid] = u
            return out

    async def autocomplete_users(
        self, channel_id: str, query: str, limit: int = 20
    ) -> list[MMUserAutocomplete]:
        """Channel-scoped user search via POST /users/search with
        `in_channel_id`. MM filters server-side to channel members matching
        `term`; unlike GET /users/autocomplete, whose `users` bucket can
        still include non-members depending on server config/version. Errors
        are wrapped in MattermostError without leaking the response body.
        """
        body = {"term": query, "in_channel_id": channel_id, "limit": limit}
        async with self._client() as client:
            r = await client.post("/users/search", json=body)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                # Do not embed r.text - the body may contain server internals.
                raise MattermostError(f"user search failed: HTTP {r.status_code}")
            return _parse_mm_users(r.json())[:limit]

    async def list_channel_members(
        self, channel_id: str, limit: int = 60
    ) -> list[MMUserAutocomplete]:
        """Channel members via GET /users?in_channel=. Backs the bare-`@`
        recent-mention prefill; stays channel-scoped (members of the saved
        card's own channel only)."""
        params = {"in_channel": channel_id, "per_page": str(limit), "page": "0"}
        async with self._client() as client:
            r = await client.get("/users", params=params)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                raise MattermostError(f"channel members failed: HTTP {r.status_code}")
            return _parse_mm_users(r.json())[:limit]

    async def resolve_usernames(
        self, channel_id: str, usernames: list[str], *, member_page: int = 200
    ) -> dict[str, MMUserAutocomplete]:
        """Resolve `@username` tokens to users, keyed by lowercase username.

        One channel-members page covers the common case; the rest go in one
        POST /users/usernames, so someone mentioned outside the channel still
        resolves, as in MM itself. That call is on the caller's own token, so
        MM omits users the caller may not see. Unknown names are absent.
        """
        wanted = {u.lower() for u in usernames if u}
        if not wanted:
            return {}

        resolved: dict[str, MMUserAutocomplete] = {}
        for m in await self.list_channel_members(channel_id, limit=member_page):
            key = m.username.lower()
            if key in wanted and key not in resolved:
                resolved[key] = m

        rest = sorted(wanted - resolved.keys())
        if not rest:
            return resolved
        async with self._client() as client:
            r = await client.post("/users/usernames", json=rest)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                raise MattermostError(f"users by username failed: HTTP {r.status_code}")
            for u in _parse_mm_users(r.json()):
                key = u.username.lower()
                if key in wanted and key not in resolved:
                    resolved[key] = u
        return resolved

    async def get_channel(self, channel_id: str, ttl: float = 3600.0) -> MMChannel:
        now = time()
        cached = _CHANNEL_CACHE.get((self._cache_scope, self.base_url, channel_id))
        if cached and (now - cached[1]) < ttl:
            return cached[0]
        async with self._client() as client:
            r = await client.get(f"/channels/{channel_id}")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            r.raise_for_status()
            d = r.json()
            channel = MMChannel(
                id=d["id"],
                name=d.get("name", ""),
                display_name=d.get("display_name", ""),
                team_id=d.get("team_id", ""),
                type=d.get("type", "O"),
                archived=bool(d.get("delete_at")),
            )
        self._remember_channel(channel, now)
        return channel

    async def get_team_slug(self, team_id: str, ttl: float = 3600.0) -> str:
        """The team's URL slug (MM's `name`), for permalinks and channel URLs."""
        return (await self._get_team(team_id, ttl))[0]

    async def get_team_display_name(self, team_id: str, ttl: float = 3600.0) -> str:
        """The team's label as MM shows it, for anything a user reads."""
        return (await self._get_team(team_id, ttl))[1]

    async def _get_team(self, team_id: str, ttl: float) -> tuple[str, str]:
        if not team_id:
            return ("", "")
        now = time()
        cached = _TEAM_CACHE.get((self._cache_scope, self.base_url, team_id))
        if cached and (now - cached[1]) < ttl:
            return cached[0]
        async with self._client() as client:
            r = await client.get(f"/teams/{team_id}")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            r.raise_for_status()
            d = r.json()
        return self._remember_team(team_id, d.get("name", ""), d.get("display_name", ""), now)

    def _remember_channel(self, channel: MMChannel, now: float) -> None:
        if len(_CHANNEL_CACHE) >= _CACHE_MAX_ENTRIES:
            _CHANNEL_CACHE.clear()
        _CHANNEL_CACHE[(self._cache_scope, self.base_url, channel.id)] = (channel, now)

    def _remember_team(
        self, team_id: str, slug: str, display_name: str, now: float
    ) -> tuple[str, str]:
        if len(_TEAM_CACHE) >= _CACHE_MAX_ENTRIES:
            _TEAM_CACHE.clear()
        # MM requires a display name, but a label is never better off blank.
        team = (slug, display_name or slug)
        _TEAM_CACHE[(self._cache_scope, self.base_url, team_id)] = (team, now)
        return team

    async def get_channels_with_team_names(
        self,
        channel_ids: list[str],
        ttl: float = 3600.0,
        *,
        max_single_fetches: int | None = None,
        include_archived: bool = False,
    ) -> dict[str, tuple[MMChannel, str]]:
        """Labels for many channels at once: channel id -> (channel, team display name).

        Two round trips regardless of how many channels, because Mattermost has
        no cross-team bulk-by-id route (`POST /teams/{id}/channels/ids` is
        team-scoped and public-only). Instead it asks the two collection
        endpoints - `/users/me/channels` and `/users/me/teams` - and filters
        here.

        Those only carry *current memberships*, so a card from a channel the
        user has left is absent and falls back to a per-channel fetch. That
        fallback is concurrent, and a channel that stays unresolvable (403/404)
        is left out of the result rather than failing the whole request: the
        caller renders it without a label. `max_single_fetches` caps that
        fallback, for channels and for teams each. What is over the cap stays
        unresolved.

        The channel listing leaves archived channels out, so each of those
        needs the fallback too, unless `include_archived` asks for them.
        """
        wanted = {cid for cid in channel_ids if cid}
        if not wanted:
            return {}
        channels = await self._resolve_channels(
            wanted, ttl, max_single_fetches, include_archived=include_archived
        )
        team_ids = {c.team_id for c in channels.values() if c.team_id}
        names = (
            await self._resolve_team_display_names(team_ids, ttl, max_single_fetches)
            if team_ids
            else {}
        )
        return {cid: (ch, names.get(ch.team_id, "")) for cid, ch in channels.items()}

    async def _resolve_channels(
        self,
        wanted: set[str],
        ttl: float,
        max_single_fetches: int | None,
        *,
        include_archived: bool = False,
    ) -> dict[str, MMChannel]:
        now = time()
        out: dict[str, MMChannel] = {}
        todo: set[str] = set()
        for cid in wanted:
            cached = _CHANNEL_CACHE.get((self._cache_scope, self.base_url, cid))
            if cached and (now - cached[1]) < ttl:
                out[cid] = cached[0]
            else:
                todo.add(cid)
        if not todo:
            return out

        # Cache every channel the listing returns, not only the wanted ones:
        # the next page of cards almost certainly draws from the same set.
        for brief in await self.list_my_channels(include_deleted=include_archived):
            channel = MMChannel(
                id=brief.id,
                name=brief.name,
                display_name=brief.display_name,
                team_id=brief.team_id,
                type=brief.type,
                archived=bool(brief.delete_at),
            )
            self._remember_channel(channel, now)
            if channel.id in todo:
                out[channel.id] = channel
                todo.discard(channel.id)

        if todo:
            rest = sorted(todo)[:max_single_fetches]
            fetched = await asyncio.gather(
                *(self.get_channel(cid, ttl=ttl) for cid in rest), return_exceptions=True
            )
            for result in fetched:
                if isinstance(result, MMChannel):
                    out[result.id] = result
                elif isinstance(result, MattermostTokenInvalidError):
                    raise result
        return out

    async def _resolve_team_display_names(
        self, team_ids: set[str], ttl: float, max_single_fetches: int | None
    ) -> dict[str, str]:
        now = time()
        out: dict[str, str] = {}
        todo: set[str] = set()
        for tid in team_ids:
            cached = _TEAM_CACHE.get((self._cache_scope, self.base_url, tid))
            if cached and (now - cached[1]) < ttl:
                out[tid] = cached[0][1]
            else:
                todo.add(tid)
        if not todo:
            return out

        for team in await self.list_my_teams():
            _, display = self._remember_team(team.id, team.name, team.display_name, now)
            if team.id in todo:
                out[team.id] = display
                todo.discard(team.id)

        if todo:
            rest = sorted(todo)[:max_single_fetches]
            fetched = await asyncio.gather(
                *(self.get_team_display_name(tid, ttl=ttl) for tid in rest),
                return_exceptions=True,
            )
            for tid, result in zip(rest, fetched, strict=True):
                if isinstance(result, str):
                    out[tid] = result
                elif isinstance(result, MattermostTokenInvalidError):
                    raise result
        return out

    async def get_user_short(self, user_id: str, ttl: float = 3600.0) -> MMUserShort:
        now = time()
        cached = self._user_cache.get(user_id)
        if cached and (now - cached[1]) < ttl:
            return cached[0]
        async with self._client() as client:
            r = await client.get(f"/users/{user_id}")
            r.raise_for_status()
            d = r.json()
            user = MMUserShort(
                id=d["id"],
                username=d.get("username", ""),
                display_name=user_display_name(d),
                last_picture_update=user_avatar_version(d),
            )
        self._user_cache[user_id] = (user, now)
        return user

    async def get_my_first_team_slug(self, ttl: float = 3600.0) -> str:
        """First team the user is in - fallback for permalinks of DM/GM channels
        that have no team_id of their own. MM-web UI routes on /{team}/pl/{id}, so a
        valid team path is required; DM routes resolve within that team context.
        """
        now = time()
        if self._first_team_slug and (now - self._first_team_fetched_at) < ttl:
            return self._first_team_slug
        async with self._client() as client:
            r = await client.get("/users/me/teams")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            r.raise_for_status()
            teams = r.json() or []
            name = teams[0].get("name", "") if teams else ""
        self._first_team_slug = name
        self._first_team_fetched_at = now
        return name

    async def save_post(self, user_id: str, post_id: str) -> None:
        """Save (flag) a post = write a flagged_post preference.

        Idempotent on Mattermost's side: PUT /preferences upserts, so saving an
        already-saved post is a no-op rather than an error.
        """
        body: list[dict[str, Any]] = [
            {
                "user_id": user_id,
                "category": "flagged_post",
                "name": post_id,
                "value": "true",
            }
        ]
        async with self._client() as client:
            r = await client.put(f"/users/{user_id}/preferences", json=body)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            r.raise_for_status()

    async def unsave_post(self, user_id: str, post_id: str) -> None:
        """Delete a flagged_post preference = unsave.

        404 is treated as success: MM returns it when the preference doesn't
        exist anymore (user unsaved it externally, e.g. via the MM UI or on
        mobile). That's exactly the state we wanted to reach, so there's no
        reason to surface it as a cleanup failure.
        """
        body: list[dict[str, Any]] = [
            {
                "user_id": user_id,
                "category": "flagged_post",
                "name": post_id,
                "value": "true",
            }
        ]
        async with self._client() as client:
            r = await client.post(f"/users/{user_id}/preferences/delete", json=body)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code == 404:
                return
            r.raise_for_status()

    async def post_exists(self, post_id: str) -> bool:
        """Return True if the post exists (200), False if it was deleted (404).

        Any other status (401, 5xx, network errors) raises - callers should
        not interpret those as "deleted" since the post could still exist.
        """
        async with self._client() as client:
            r = await client.get(f"/posts/{post_id}")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code == 404:
                return False
            r.raise_for_status()
            return True

    async def upload_file(
        self, *, channel_id: str, filename: str, content: bytes
    ) -> MMFileUploaded:
        """Upload a single file for later attachment to a post.

        Wraps `POST /files`. Raises `MattermostTokenInvalidError` on 401,
        `MattermostFileTooLargeError` on 413, and `MattermostError` otherwise.
        """
        async with self._client() as client:
            files = {"files": (filename, content)}
            data = {"channel_id": channel_id}
            r = await client.post("/files", data=data, files=files)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code == 413:
                try:
                    detail = r.json().get("message", "file too large")
                except (ValueError, AttributeError):
                    # ValueError: body not valid JSON.
                    # AttributeError: body is a JSON list or scalar (no .get).
                    detail = "file too large"
                raise MattermostFileTooLargeError(detail)
            if r.status_code >= 400:
                # Do not embed r.text in the exception: the message may end up
                # stored in card.cleanup_last_error and surfaced via the API.
                raise MattermostError(
                    f"upload failed: HTTP {r.status_code}", status_code=r.status_code
                )
            payload = r.json() or {}
            infos = payload.get("file_infos") or []
            if not infos:
                raise MattermostError("upload response missing file_infos")
            info = infos[0]
            return MMFileUploaded(
                id=info["id"],
                name=info.get("name", filename),
                mime_type=info.get("mime_type", "application/octet-stream"),
                size=info.get("size"),
            )

    async def create_post(
        self,
        *,
        channel_id: str,
        message: str,
        root_id: str | None = None,
        file_ids: list[str] | None = None,
        pending_post_id: str | None = None,
        marker: str | None = None,
    ) -> MMPost:
        """Create a post via `POST /posts`.

        Mirrors the first-party MM UI limit of 5 file_ids per post (server
        hard-limit is ~10). Rejects >5 client-side to fail fast and keep posts
        consistent with what MM's own clients produce.

        `pending_post_id` makes the create idempotent: Mattermost dedupes a repeat
        create with the same pending_post_id (short server-side cache) and returns
        the existing post, so a retry after a lost response does not double-post.
        `marker` is stored on the post itself, for `find_marked_post`.
        """
        if file_ids and len(file_ids) > MAX_FILE_REFS:
            raise ValueError(f"max {MAX_FILE_REFS} file_ids per post, got {len(file_ids)}")
        body: dict[str, Any] = {"channel_id": channel_id, "message": message}
        if root_id:
            body["root_id"] = root_id
        if file_ids:
            body["file_ids"] = list(file_ids)
        if pending_post_id:
            body["pending_post_id"] = pending_post_id
        if marker:
            body["props"] = {POST_MARKER_PROP: marker}
        async with self._client() as client:
            r = await client.post("/posts", json=body)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                # Do not embed r.text - see upload_file for rationale.
                raise MattermostError(
                    f"create_post failed: HTTP {r.status_code}", status_code=r.status_code
                )
            p = r.json() or {}
            return MMPost(
                id=p["id"],
                channel_id=p["channel_id"],
                user_id=p["user_id"],
                message=p.get("message", ""),
                create_at_ms=p.get("create_at", 0),
                root_id=p.get("root_id") or None,
                files=[],
                reply_count=int(p.get("reply_count") or 0),
                update_at_ms=int(p.get("update_at") or 0),
            )

    async def _get_posts_since(self, channel_id: str, since_ms: int) -> dict[str, Any]:
        async with self._client() as client:
            r = await client.get(
                f"/channels/{channel_id}/posts",
                params={"since": str(since_ms), "skipFetchThreads": "true"},
            )
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            r.raise_for_status()
            return r.json()

    async def list_new_posts(self, channel_id: str, since_ms: int) -> list[dict[str, Any]]:
        """What people wrote in the channel after `since_ms`, thread replies included.

        `since` goes by update_at, so older posts that were edited or got a
        reaction come along; those, deleted posts and system messages are left out.
        """
        data = await self._get_posts_since(channel_id, since_ms)
        return [
            p
            for p in data["posts"].values()
            if int(p.get("create_at") or 0) > since_ms
            and not p.get("delete_at")
            # An edit leaves a copy of the old version behind.
            and not p.get("original_id")
            and not (p.get("type") or "").startswith("system_")
        ]

    async def find_marked_post(
        self, channel_id: str, marker: str, *, since: datetime
    ) -> MMPost | None:
        """The post `create_post` made with this marker, or None when there is none.

        `since` also returns thread replies and posts deleted in the meantime.
        Reading it leaves the channel's read state alone. Raises when the answer
        is cut off at Mattermost's limit, because then a missing post says nothing.
        """
        data = await self._get_posts_since(channel_id, int(since.timestamp() * 1000))
        for p in data["posts"].values():
            # An edit leaves a copy of the old version behind, props included.
            if p.get("original_id") or (p.get("props") or {}).get(POST_MARKER_PROP) != marker:
                continue
            return MMPost(
                id=p["id"],
                channel_id=p["channel_id"],
                user_id=p["user_id"],
                message=p.get("message", ""),
                create_at_ms=int(p.get("create_at") or 0),
                root_id=p.get("root_id") or None,
                update_at_ms=int(p.get("update_at") or 0),
            )
        if len(data["order"]) >= POSTS_SINCE_LIMIT:
            raise MattermostError("too many posts since the send to find it")
        return None

    async def add_reaction(self, *, user_id: str, post_id: str, emoji_name: str) -> None:
        body = {"user_id": user_id, "post_id": post_id, "emoji_name": emoji_name}
        async with self._client() as client:
            r = await client.post("/reactions", json=body)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                # Do not embed r.text - see upload_file for rationale.
                raise MattermostError(f"add_reaction failed: HTTP {r.status_code}")

    async def remove_reaction(self, *, user_id: str, post_id: str, emoji_name: str) -> None:
        async with self._client() as client:
            r = await client.delete(f"/users/{user_id}/posts/{post_id}/reactions/{emoji_name}")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code not in (200, 204):
                # Do not embed r.text - see upload_file for rationale.
                raise MattermostError(f"remove_reaction failed: HTTP {r.status_code}")

    # ---- Custom emoji ----------------------------------------------------------

    def _fresh_custom_emoji(self) -> dict[str, str] | None:
        cached = _CUSTOM_EMOJI_CACHE.get((self._cache_scope, self.base_url))
        if cached and (time() - cached[1]) < _CUSTOM_EMOJI_TTL:
            return cached[0]
        return None

    async def list_custom_emoji(self) -> list[str]:
        """The names of the server's custom emoji, sorted. Cached per account;
        empty when the server has custom emoji switched off. A 401 or an
        upstream failure raises and leaves nothing cached."""
        by_name = self._fresh_custom_emoji()
        if by_name is None:
            key = (self._cache_scope, self.base_url)
            lock = _CUSTOM_EMOJI_LOCKS.setdefault(key, asyncio.Lock())
            try:
                async with lock:
                    by_name = self._fresh_custom_emoji()
                    if by_name is None:
                        by_name = {e.name: e.id for e in await self.fetch_custom_emoji()}
                        if len(_CUSTOM_EMOJI_CACHE) >= _CUSTOM_EMOJI_MAX_ACCOUNTS:
                            _CUSTOM_EMOJI_CACHE.clear()
                        _CUSTOM_EMOJI_CACHE[key] = (by_name, time())
            finally:
                if _CUSTOM_EMOJI_LOCKS.get(key) is lock:
                    del _CUSTOM_EMOJI_LOCKS[key]
        return sorted(by_name)

    async def get_custom_emoji_image(self, name: str) -> MMEmojiImage | None:
        """A custom emoji's image by name, or None when there is no such emoji
        (or custom emoji are switched off). `name` must already be validated.

        One hop when the account's cached list knows the id. Otherwise two,
        because Mattermost has no image-by-name route, and the id found then
        joins the cached list. A cached id that no longer resolves is dropped
        and the name looked up once."""
        by_name = self._fresh_custom_emoji()
        emoji_id = by_name.get(name) if by_name is not None else None
        if by_name is not None and emoji_id is not None:
            img = await self.fetch_custom_emoji_image(emoji_id)
            if img is not None:
                return img
            by_name.pop(name, None)
        found = await self.fetch_custom_emoji_by_name(name)
        if found is None:
            return None
        emoji_id, img = found
        by_name = self._fresh_custom_emoji()
        if by_name is not None:
            by_name[name] = emoji_id
        return img

    async def fetch_custom_emoji(self) -> list[MMCustomEmoji]:
        """Every custom emoji on the server by name, up to _CUSTOM_EMOJI_MAX,
        uncached. Empty when the server has custom emoji switched off."""
        found: list[MMCustomEmoji] = []
        async with self._client() as client:
            for page in range(_CUSTOM_EMOJI_MAX // _CUSTOM_EMOJI_PAGE):
                params = {"page": str(page), "per_page": str(_CUSTOM_EMOJI_PAGE), "sort": "name"}
                r = await client.get("/emoji", params=params)
                if r.status_code == 401:
                    raise MattermostTokenInvalidError("unauthorized")
                if r.status_code == _CUSTOM_EMOJI_DISABLED:
                    return []
                if r.status_code >= 400:
                    raise MattermostError(
                        f"list custom emoji failed: HTTP {r.status_code}",
                        status_code=r.status_code,
                    )
                try:
                    raw = r.json()
                except ValueError:
                    raise MattermostError("list custom emoji failed: not JSON") from None
                found.extend(_parse_custom_emoji(raw))
                # The raw length, not the parsed one: a skipped item is no last page.
                if not isinstance(raw, list) or len(raw) < _CUSTOM_EMOJI_PAGE:
                    break
        return found

    async def fetch_custom_emoji_by_name(self, name: str) -> tuple[str, MMEmojiImage] | None:
        """A custom emoji's id and image by name, uncached, or None when there
        is no such emoji. `name` must already be validated."""
        async with self._client(timeout=15.0) as client:
            meta = await client.get(f"/emoji/name/{name}")
            if meta.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if meta.status_code in (404, _CUSTOM_EMOJI_DISABLED):
                return None
            if meta.status_code >= 400:
                raise MattermostError(
                    f"custom emoji lookup failed: HTTP {meta.status_code}",
                    status_code=meta.status_code,
                )
            try:
                data = meta.json()
            except ValueError:
                return None
            emoji_id = data.get("id") if isinstance(data, dict) else None
            if not isinstance(emoji_id, str) or not _CUSTOM_EMOJI_ID_RE.fullmatch(emoji_id):
                return None
            img = self._custom_emoji_image_from(await client.get(f"/emoji/{emoji_id}/image"))
        return None if img is None else (emoji_id, img)

    async def fetch_custom_emoji_image(self, emoji_id: str) -> MMEmojiImage | None:
        """A custom emoji's image by id, uncached, or None when it is gone."""
        async with self._client(timeout=15.0) as client:
            return self._custom_emoji_image_from(await client.get(f"/emoji/{emoji_id}/image"))

    @staticmethod
    def _custom_emoji_image_from(img: httpx.Response) -> MMEmojiImage | None:
        if img.status_code == 401:
            raise MattermostTokenInvalidError("unauthorized")
        if img.status_code in (404, _CUSTOM_EMOJI_DISABLED):
            return None
        if img.status_code >= 400:
            raise MattermostError(
                f"custom emoji image failed: HTTP {img.status_code}",
                status_code=img.status_code,
            )
        return MMEmojiImage(
            content=img.content,
            content_type=img.headers.get("content-type", "image/png"),
        )

    # ---- New-message composer: target & people lookups, DM resolution ----------

    async def list_my_teams(self, ttl: float = 300.0) -> list[MMTeam]:
        """Teams the current user belongs to (GET /users/me/teams)."""
        async with self._client() as client:
            r = await client.get("/users/me/teams")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                raise MattermostError(
                    f"list teams failed: HTTP {r.status_code}", status_code=r.status_code
                )
            raw = r.json() or []
        out: list[MMTeam] = []
        for t in raw if isinstance(raw, list) else []:
            if not isinstance(t, dict):
                continue
            tid = t.get("id")
            if isinstance(tid, str) and tid:
                out.append(
                    MMTeam(id=tid, name=t.get("name", ""), display_name=t.get("display_name", ""))
                )
        return out

    async def list_my_channels(self, include_deleted: bool = False) -> list[MMChannelBrief]:
        """Every channel the current user is a member of, across teams
        (GET /users/me/channels, MM >= 6.1). Includes D/G channels; the caller
        filters. team_id is empty for D/G. Archived channels only come along
        with `include_deleted`. Returns lean briefs, never raw dicts."""
        params = {"include_deleted": "true"} if include_deleted else None
        async with self._client() as client:
            r = await client.get("/users/me/channels", params=params)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                raise MattermostError(
                    f"list channels failed: HTTP {r.status_code}", status_code=r.status_code
                )
            raw = r.json() or []
        out: list[MMChannelBrief] = []
        for c in raw if isinstance(raw, list) else []:
            brief = _parse_channel_brief(c)
            if brief is not None:
                out.append(brief)
        return out

    # ---- Postvak: unread channels/threads, sidebar, read-cursor writes --------

    async def list_my_channel_memberships(self) -> list[MMChannelMembership]:
        """Every channel_member row for the current user, cross-team
        (GET /users/me/channel_members), with its unread counts, mute state and
        last_viewed_at.

        Paged: this endpoint serves 60 rows without an explicit per_page, and a
        membership that does not arrive drops its channel from the Postvak
        entirely. The walk also stops on a page that adds nothing new, because
        a sibling endpoint (/users/me/channels) ignores paging and serves the
        full list for every page - a short-page check alone never terminates
        against that.
        """
        out: list[MMChannelMembership] = []
        seen: set[str] = set()
        async with self._client() as client:
            for page in range(_MEMBERSHIP_MAX_PAGES):
                rows = await self._membership_page(client, page)
                before = len(seen)
                out.extend(self._parse_memberships(rows, seen))
                if len(rows) < _MEMBERSHIP_PAGE or len(seen) == before:
                    break
            else:
                # Only a page past the cap can tell a truncated walk from one
                # that ended exactly on it; its rows stay out.
                beyond = await self._membership_page(client, _MEMBERSHIP_MAX_PAGES)
                if any(True for _ in self._parse_memberships(beyond, seen)):
                    log.warning(
                        "mm_memberships_truncated",
                        pages=_MEMBERSHIP_MAX_PAGES,
                        memberships=len(out),
                    )
        return out

    @staticmethod
    async def _membership_page(client: httpx.AsyncClient, page: int) -> list[Any]:
        r = await client.get(
            "/users/me/channel_members",
            params={"page": str(page), "per_page": str(_MEMBERSHIP_PAGE)},
        )
        if r.status_code == 401:
            raise MattermostTokenInvalidError("unauthorized")
        if r.status_code >= 400:
            raise MattermostError(
                f"channel memberships failed: HTTP {r.status_code}",
                status_code=r.status_code,
            )
        raw = r.json() or []
        return raw if isinstance(raw, list) else []

    @staticmethod
    def _parse_memberships(rows: list[Any], seen: set[str]) -> Iterator[MMChannelMembership]:
        for m in rows:
            if not isinstance(m, dict):
                continue
            cid = m.get("channel_id")
            if not isinstance(cid, str) or not cid:
                continue
            if cid in seen:
                continue
            seen.add(cid)
            notify_props = m.get("notify_props")
            if not isinstance(notify_props, dict):
                notify_props = {}
            yield MMChannelMembership(
                channel_id=cid,
                msg_count=int(m.get("msg_count") or 0),
                msg_count_root=int(m.get("msg_count_root") or 0),
                mention_count=int(m.get("mention_count") or 0),
                mention_count_root=int(m.get("mention_count_root") or 0),
                last_viewed_at_ms=int(m.get("last_viewed_at") or 0),
                muted=notify_props.get("mark_unread") == "mention",
                auto_follow_threads=notify_props.get("channel_auto_follow_threads") == "on",
            )

    async def get_unread_posts(
        self,
        user_id: str,
        channel_id: str,
        *,
        limit_before: int = 30,
        limit_after: int = 30,
        collapsed_threads: bool = False,
    ) -> dict[str, Any]:
        """Posts around the first unread post in a channel
        (GET /users/{user_id}/channels/{channel_id}/posts/unread).

        Returns the raw MM PostList {order, posts}, like get_channel_posts /
        get_thread - the caller shapes it. MM bounds limit_before to 0-200 and
        limit_after to 1-200; those bounds are enforced server-side, not here.
        Without `collapsed_threads` Mattermost returns replies too, whatever the
        user's Collapsed Reply Threads setting.
        """
        params = {"limit_before": str(limit_before), "limit_after": str(limit_after)}
        if collapsed_threads:
            params["collapsedThreads"] = "true"
        async with self._client() as client:
            r = await client.get(
                f"/users/{user_id}/channels/{channel_id}/posts/unread", params=params
            )
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                raise MattermostError(
                    f"get unread posts failed: HTTP {r.status_code}", status_code=r.status_code
                )
            data = r.json()
            if not isinstance(data, dict):
                return {"order": [], "posts": {}}
            return data

    async def list_unread_threads(
        self, user_id: str, team_id: str
    ) -> tuple[list[MMThreadSummary], int]:
        """Unread root-level threads for a team
        (GET /users/{user_id}/teams/{team_id}/threads?unread=true).

        Returns (threads, total_unread_threads). unread/before/after/excludeDirect
        are accepted by this endpoint but not documented in the published
        OpenAPI - unread=true is the only one this method needs.
        """
        async with self._client() as client:
            r = await client.get(
                f"/users/{user_id}/teams/{team_id}/threads", params={"unread": "true"}
            )
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                raise MattermostError(
                    f"list unread threads failed: HTTP {r.status_code}",
                    status_code=r.status_code,
                )
            data = r.json()
            if not isinstance(data, dict):
                return [], 0
        threads: list[MMThreadSummary] = []
        for t in data.get("threads") or []:
            parsed = _parse_thread_summary(t)
            if parsed is not None:
                threads.append(parsed)
        return threads, int(data.get("total_unread_threads") or 0)

    async def list_sidebar_categories(self, user_id: str, team_id: str) -> list[MMSidebarCategory]:
        """A user's channel sidebar categories for a team, in the user's own order
        (GET /users/{user_id}/teams/{team_id}/channels/categories)."""
        async with self._client() as client:
            r = await client.get(f"/users/{user_id}/teams/{team_id}/channels/categories")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                raise MattermostError(
                    f"list sidebar categories failed: HTTP {r.status_code}",
                    status_code=r.status_code,
                )
            data = r.json()
            if not isinstance(data, dict):
                return []
        out: list[MMSidebarCategory] = []
        for c in data.get("categories") or []:
            parsed = _parse_sidebar_category(c, team_id)
            if parsed is not None:
                out.append(parsed)
        order = data.get("order")
        if isinstance(order, list):
            rank = {cid: i for i, cid in enumerate(order) if isinstance(cid, str)}
            out.sort(key=lambda c: rank.get(c.id, len(order)))
        return out

    async def set_post_unread(self, user_id: str, post_id: str) -> None:
        """Mark everything from `post_id` onward as unread
        (POST /users/{user_id}/posts/{post_id}/set_unread).

        The published OpenAPI has no requestBody for this endpoint, but the
        handler reads collapsed_threads_supported from it. We support CRT -
        Postvak shows threads as their own rows - so true is not a lie.
        """
        async with self._client() as client:
            r = await client.post(
                f"/users/{user_id}/posts/{post_id}/set_unread",
                json={"collapsed_threads_supported": True},
            )
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                # Do not embed r.text - see upload_file for rationale.
                raise MattermostError(
                    f"set unread failed: HTTP {r.status_code}", status_code=r.status_code
                )

    async def mark_channel_read(self, user_id: str, channel_id: str) -> None:
        """Mark a whole channel read, unbounded - the watermark lands on the
        server's clock, not on a named post (POST /channels/members/{user_id}/view).

        `prev_channel_id` is left out: it only affects which channel MM treats
        as "switched from" for its own view-history bookkeeping, nothing this
        client depends on.
        """
        async with self._client() as client:
            r = await client.post(
                f"/channels/members/{user_id}/view",
                json={"channel_id": channel_id, "collapsed_threads_supported": True},
            )
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                # Do not embed r.text - see upload_file for rationale.
                raise MattermostError(
                    f"mark channel read failed: HTTP {r.status_code}", status_code=r.status_code
                )

    async def mark_thread_read(
        self, user_id: str, team_id: str, thread_id: str, timestamp_ms: int
    ) -> None:
        """Move a thread's read cursor
        (PUT /users/{user_id}/teams/{team_id}/threads/{thread_id}/read/{timestamp})."""
        async with self._client() as client:
            r = await client.put(
                f"/users/{user_id}/teams/{team_id}/threads/{thread_id}/read/{timestamp_ms}"
            )
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                # Do not embed r.text - see upload_file for rationale.
                raise MattermostError(
                    f"mark thread read failed: HTTP {r.status_code}", status_code=r.status_code
                )

    async def set_thread_following(
        self, user_id: str, team_id: str, thread_id: str, *, following: bool
    ) -> None:
        """Follow or unfollow a thread
        (PUT or DELETE /users/{user_id}/teams/{team_id}/threads/{thread_id}/following).

        Following moves the thread's read cursor to now: the replies already
        there count as read, and only later ones become unread.
        """
        path = f"/users/{user_id}/teams/{team_id}/threads/{thread_id}/following"
        async with self._client() as client:
            r = await (client.put(path) if following else client.delete(path))
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                # Do not embed r.text - see upload_file for rationale.
                raise MattermostError(
                    f"set thread following failed: HTTP {r.status_code}",
                    status_code=r.status_code,
                )

    async def set_channel_auto_follow_threads(
        self, user_id: str, channel_id: str, *, enabled: bool
    ) -> None:
        """Whether every new thread in a channel is followed automatically
        (PUT /channels/{channel_id}/members/{user_id}/notify_props).

        The server merges the keys it is given into the stored props, so the
        other notification settings stay as they are.
        """
        async with self._client() as client:
            r = await client.put(
                f"/channels/{channel_id}/members/{user_id}/notify_props",
                json={"channel_auto_follow_threads": "on" if enabled else "off"},
            )
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                # Do not embed r.text - see upload_file for rationale.
                raise MattermostError(
                    f"set channel auto-follow failed: HTTP {r.status_code}",
                    status_code=r.status_code,
                )

    async def get_collapsed_threads_setting(self) -> str:
        """The server's CollapsedThreads client-config value
        (GET /config/client?format=old, key "CollapsedThreads").

        Absent on an older server that predates CRT - treated as always_on,
        matching the current server default rather than the absent-key default.
        """
        async with self._client() as client:
            r = await client.get("/config/client", params={"format": "old"})
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                raise MattermostError(
                    f"get client config failed: HTTP {r.status_code}", status_code=r.status_code
                )
            data = r.json()
        if not isinstance(data, dict):
            return "always_on"
        return str(data.get("CollapsedThreads") or "always_on")

    async def get_user_preference(self, user_id: str, category: str, name: str) -> str | None:
        """A single user preference value
        (GET /users/{id}/preferences/{category}/name/{name}). None when unset,
        which Mattermost answers with 400, not 404."""
        async with self._client() as client:
            r = await client.get(f"/users/{user_id}/preferences/{category}/name/{name}")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code == 400:
                return None
            if r.status_code >= 400:
                raise MattermostError(
                    f"get user preference failed: HTTP {r.status_code}", status_code=r.status_code
                )
            data = r.json()
            if not isinstance(data, dict):
                return None
            return data.get("value")

    async def get_team_order(self, user_id: str) -> list[str]:
        """The team ids in the order the user dragged them
        (GET /users/{id}/preferences/teams_order). Empty when never set, which
        Mattermost answers with 404. The preference has an empty name, so
        get_user_preference cannot address it."""
        async with self._client() as client:
            r = await client.get(f"/users/{user_id}/preferences/teams_order")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code == 404:
                return []
            if r.status_code >= 400:
                raise MattermostError(
                    f"get team order failed: HTTP {r.status_code}", status_code=r.status_code
                )
            data = r.json()
        if not isinstance(data, list):
            return []
        value = next(
            (p.get("value") for p in data if isinstance(p, dict) and p.get("name") == ""), ""
        )
        # fullmatch, because `$` alone lets a trailing newline through.
        return list(dict.fromkeys(t for t in as_str(value).split(",") if MM_ID_RE.fullmatch(t)))

    async def search_people(
        self, query: str, *, team_id: str | None = None, limit: int = 20
    ) -> list[MMUserAutocomplete]:
        """Server-wide (or team-scoped) people search via POST /users/search.

        Unlike autocomplete_users this is NOT channel-scoped: the composer needs
        to DM anyone the requester may see. MM enforces per-requester visibility
        and the RestrictDirectMessage config server-side, so an empty result is
        a valid answer, not an error. `allow_inactive` is off (no deactivated
        accounts). Errors are wrapped without leaking the response body."""
        body: dict[str, Any] = {"term": query, "limit": limit, "allow_inactive": False}
        if team_id:
            body["team_id"] = team_id
        async with self._client() as client:
            r = await client.post("/users/search", json=body)
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                raise MattermostError(
                    f"people search failed: HTTP {r.status_code}", status_code=r.status_code
                )
            return _parse_mm_users(r.json())[:limit]

    async def is_team_member(self, team_id: str, user_id: str) -> bool:
        """True if `user_id` is an active member of `team_id`
        (GET /teams/{team_id}/members/{user_id}). 404 -> not a member (not an
        error). Used at submit-time to check a DM target shares a team with the
        requester before the DM channel is created."""
        async with self._client() as client:
            r = await client.get(f"/teams/{team_id}/members/{user_id}")
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code == 404:
                return False
            if r.status_code >= 400:
                raise MattermostError(
                    f"team member check failed: HTTP {r.status_code}", status_code=r.status_code
                )
            data = r.json() or {}
        # MM keeps a member row with delete_at > 0 for a former member.
        return isinstance(data, dict) and not int(data.get("delete_at") or 0)

    async def create_direct_channel(self, my_user_id: str, other_user_id: str) -> MMChannel:
        """Get-or-create the DM channel between two users (POST /channels/direct,
        idempotent - returns the existing DM if present). The body is a JSON
        array [me, other], not an object. Called at submit-time so a new-message
        DM row carries a real channel_id before it leaves draft."""
        async with self._client() as client:
            r = await client.post("/channels/direct", json=[my_user_id, other_user_id])
            if r.status_code == 401:
                raise MattermostTokenInvalidError("unauthorized")
            if r.status_code >= 400:
                raise MattermostError(
                    f"create direct channel failed: HTTP {r.status_code}",
                    status_code=r.status_code,
                )
            d = r.json() or {}
        return MMChannel(
            id=d["id"],
            name=d.get("name", ""),
            display_name=d.get("display_name", ""),
            team_id=d.get("team_id") or "",
            type=d.get("type", "D"),
        )

    def build_permalink(self, team_slug: str, post_id: str) -> str:
        """The web-UI link to one post. `base_url` is /api/v4; strip that.

        Without a team (DM/GM) the link goes through `/_redirect/pl/{id}`, the
        route MM added in 5.16 for exactly this: it lands on the reader's last
        visited team and the permalink view then resolves the post itself and
        rewrites the URL. A bare `/pl/{id}` is NOT a route - the web client's
        router reads the first segment as a team name, finds no team called
        "pl", and shows `/error?type=team_not_found`.
        """
        web_base = self.base_url.removesuffix("/api/v4")
        if team_slug:
            return f"{web_base}/{team_slug}/pl/{post_id}"
        return f"{web_base}/_redirect/pl/{post_id}"

    def build_channel_url(self, team_slug: str, channel_name: str) -> str:
        """The form MM's own "Copy Link" produces, and the only cross-team
        channel reference: `~slug` linkifies against the reader's current team
        only, and there is no team-qualified `~` syntax."""
        web_base = self.base_url.removesuffix("/api/v4")
        return f"{web_base}/{team_slug}/channels/{channel_name}"


def _error_id(r: httpx.Response) -> str:
    """The `id` of a Mattermost error body, never its message."""
    try:
        data = r.json()
    except ValueError:
        return ""
    return as_str(data.get("id")) if isinstance(data, dict) else ""


def classify_kind(mime: str) -> str:
    """Derived `kind` field - drives UI rendering (image thumbnail / pdf-chip / generic)."""
    if mime == "application/pdf":
        return "pdf"
    if mime.startswith("image/"):
        return "image"
    return "other"


def post_metadata(post: dict[str, Any]) -> dict[str, Any]:
    """Return a post's `metadata` object, or `{}` when MM sent a non-object."""
    meta = post.get("metadata")
    return meta if isinstance(meta, dict) else {}


def post_text(post: dict[str, Any]) -> str:
    """The post's `message` plus its `props.attachments` as markdown.

    Bots and integrations often send an empty `message` and put everything in
    Slack-style message attachments, which would otherwise render as nothing.
    """
    parts = [as_str(post.get("message"))]
    props = post.get("props")
    attachments = props.get("attachments") if isinstance(props, dict) else None
    if isinstance(attachments, list):
        parts.extend(_attachment_markdown(a) for a in attachments if isinstance(a, dict))
    return "\n\n".join(p for p in parts if p.strip())


_HEX_COLOR_RE = re.compile(r"#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})")


def _attachment_markdown(att: dict[str, Any]) -> str:
    body: list[str] = []
    author = as_str(att.get("author_name")).strip()
    if author:
        body.append(author)
    title = as_str(att.get("title")).strip()
    if title:
        link = as_str(att.get("title_link")).strip()
        body.append(f"**[{title}](<{link}>)**" if link else f"**{title}**")
    text = as_str(att.get("text")).strip()
    if text:
        body.append(text)
    fields = att.get("fields")
    for f in fields if isinstance(fields, list) else []:
        if not isinstance(f, dict):
            continue
        name = as_str(f.get("title")).strip()
        value = f.get("value")
        value = str(value).strip() if isinstance(value, (str, int, float)) else ""
        if name or value:
            body.append("\n".join(x for x in (f"**{name}**" if name else "", value) if x))
    footer = as_str(att.get("footer")).strip()
    if footer:
        body.append(footer)
    if not body:
        body.append(as_str(att.get("fallback")).strip())
    inner = "\n\n".join(b for b in body if b)
    if inner:
        color = as_str(att.get("color")).strip()
        attr = f' data-mm-color="{color}"' if _HEX_COLOR_RE.fullmatch(color) else ""
        # The blank lines matter: without them the markdown inside stays raw HTML.
        inner = f'<div class="mm-attachment"{attr}>\n\n{inner}\n\n</div>'
    return "\n\n".join(b for b in [as_str(att.get("pretext")).strip(), inner] if b)


def _extract_files(post: dict[str, Any]) -> list[MMFile]:
    """Parse metadata.files from an MM post-dict.

    MM provides per post a `metadata.files: [{id, name, mime_type, width, height, size, ...}]`.
    All attachments are included; `kind` is derived from the MIME type so the
    frontend renders images inline and shows PDFs/other files as links.
    """
    files = post_metadata(post).get("files") or []
    if not isinstance(files, list):
        return []
    out: list[MMFile] = []
    for f in files:
        if not isinstance(f, dict):
            continue
        fid = f.get("id")
        if not isinstance(fid, str) or not fid:
            continue
        mime = as_str(f.get("mime_type"))
        out.append(
            MMFile(
                id=fid,
                name=as_str(f.get("name")),
                mime_type=mime,
                width=f.get("width") if isinstance(f.get("width"), int) else None,
                height=f.get("height") if isinstance(f.get("height"), int) else None,
                size=f.get("size") if isinstance(f.get("size"), int) else None,
                kind=classify_kind(mime),
            )
        )
    return out
