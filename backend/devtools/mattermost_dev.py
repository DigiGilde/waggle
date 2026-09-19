"""A fake MattermostClient for local dev, so the composer works without a real
Mattermost server. Returns a small fixed set of channels + people, a synthetic
channel timeline behind the context window, a separate synthetic thread behind
the thread view, and pretends every send/upload succeeds. A card's own saved
post gets a body derived from its post id (`_saved_post_message`), since a
refs-only card carries no text to hand over. Only ever used when
WAGGLE_DEV_MM_MOCK=1 (gated in
deps.get_mm_client_for_card and scheduled_runner) - never in production,
mirroring the dev-login and dev-seed boundary.

Lives outside the `waggle` package, which the container image does not copy, so
a production image carries no fake Mattermost at all. `create_app` already
vetoes the flag in production; this is the second, independent layer.

`CONTEXT_VARIANTS` lets one card ask for a specific thread shape: dev-seed names
a shape in the saved post id, the mock reads it back out. That is the whole
contract between the two, and dev-seed builds its cards from the same table.
"""

from __future__ import annotations

import asyncio
import functools
import inspect
import os
import time
import uuid
from collections.abc import Callable, Coroutine
from typing import Any

from waggle.integrations.mattermost import (
    MattermostClient,
    MMChannel,
    MMChannelBrief,
    MMFileUploaded,
    MMPost,
    MMTeam,
    MMUser,
    MMUserAutocomplete,
    MMUserShort,
    set_client_factory,
)


def _mmid(seed: str) -> str:
    """A stable, valid Mattermost-style id (26 lowercase alphanumerics) from a
    short seed. Submit-time validation (mm_targets_service's `_MM_ID_RE`) rejects
    anything else, so the mock's channels/people must use the real id shape or a
    schedule/send fails with "ongeldig kanaal-id"."""
    return (seed + "x" * 26)[:26]


# The channel every synthetic timeline/thread post is stamped with, regardless
# of which channel a card's source_data names for display. dev-seed uses this
# same id for every Mattermost card's channel_id, so a card's claimed channel
# always matches what get_thread/get_channel_posts actually return - a card
# naming its own invented channel id would fail mm_context_thread's
# expect_channel_id check on every request.
TIMELINE_CHANNEL_ID = _mmid("devtown")

_ME = MMUser(id=_mmid("devme"), username="me", display_name="Ik (dev)")
_TEAM = MMTeam(id=_mmid("devteam"), name="dev", display_name="Dev Team")
_TEAM2 = MMTeam(id=_mmid("devteam2"), name="ops", display_name="Ops Team")

_PEOPLE = [
    MMUserAutocomplete(id=_mmid("devsam"), username="sam", display_name="Sam Vega"),
    MMUserAutocomplete(id=_mmid("devnoor"), username="noor", display_name="Noor Bakker"),
    MMUserAutocomplete(id=_mmid("devalex"), username="alex", display_name="Alex de Vries"),
]
_PEOPLE_BY_ID = {p.id: p for p in _PEOPLE}
# The dev user resolves like anyone else, so a reaction of his own reads as a
# name in the reactor list instead of a bare id.
_KNOWN_USERS: dict[str, MMUser | MMUserAutocomplete] = {_ME.id: _ME, **_PEOPLE_BY_ID}
# _ME first, so every reacted-to post has one reaction the tester owns.
_REACTORS = [_ME.id, *_PEOPLE_BY_ID]

# A synthetic channel timeline for the context window and the thread view. The
# saved post of a card is an arbitrary id (dev-seed writes its own), so it does
# not sit in this list: it occupies _ANCHOR_INDEX, which is never generated.
_TIMELINE_LEN = 13
_ANCHOR_INDEX = 6
_TIMELINE_BASE_MS = 1_750_000_000_000
_TIMELINE_STEP_MS = 60_000

# The channel post a reply card's thread hangs off. Inside the first window, so
# the nested timeline shows the thread at its root rather than at the anchor.
_THREAD_ROOT_INDEX = 5
_THREAD_ROOT_MESSAGE = "Dev-mock threadstart: wie pakt dit op?"

# Attachments and reactions sit on fixed slots rather than on the anchor: the
# question they answer is how these render *inside* a panel - beside a channel
# post, nested under a root, hidden behind the collapse row - which the card's
# own attachments cannot show. File ids carry the devtools.fake_files prefixes,
# so a fake-mm on the account's base_url serves real bytes for them.
_IMAGE_FILE = {"name": "schema.png", "mime_type": "image/png", "size": 12345}
_PDF_FILE = {"name": "notitie.pdf", "mime_type": "application/pdf", "size": 4096}

_TIMELINE_FILES: dict[int, dict[str, Any]] = {
    3: {"id": "devimgkanaal03", **_IMAGE_FILE},
    8: {"id": "devpdfkanaal08", **_PDF_FILE},
}
_TIMELINE_REACTIONS: dict[int, tuple[str, ...]] = {
    3: ("heart",),
    # The root of a reply card's thread: reactions that stay on screen while the
    # replies beside them are folded away.
    _THREAD_ROOT_INDEX: ("thumbsup", "tada", "eyes"),
}

# Channel posts other than the card's own root that have replies, so the window
# can show a count on a neighbour and unfold it. Index 5 is excluded: that is
# the card's own thread root.
_TIMELINE_REPLIES: dict[int, int] = {3: 2, 9: 4}

# Both slots are folded away unless the saved message is one of them, so these
# are the reactions and files that only a collapse row reveals.
_THREAD_FILES: dict[int, dict[str, Any]] = {
    2: {"id": "devimgthread02", **_IMAGE_FILE},
    3: {"id": "devpdfthread03", **_PDF_FILE},
}
_THREAD_REACTIONS: dict[int, tuple[str, ...]] = {2: ("rocket", "eyes"), 3: ("white_check_mark",)}


def _timeline_post_id(index: int) -> str:
    return _mmid(f"devctx{index}")


def _metadata(
    post_id: str, create_at: int, file: dict[str, Any] | None, emojis: tuple[str, ...]
) -> dict[str, Any]:
    """MM's post `metadata`, carrying whatever this slot was given."""
    md: dict[str, Any] = {}
    if file is not None:
        md["files"] = [file]
    if emojis:
        md["reactions"] = [
            {
                "user_id": _REACTORS[i % len(_REACTORS)],
                "post_id": post_id,
                "emoji_name": name,
                "create_at": create_at + i,
            }
            for i, name in enumerate(emojis)
        ]
    return md


def _is_foreign(post_id: str) -> bool:
    """A card's own post id, written by dev-seed or an import: not on the timeline."""
    return all(_timeline_post_id(i) != post_id for i in range(_TIMELINE_LEN))


def _timeline_index(post_id: str) -> int:
    """Where `post_id` sits on the timeline; the anchor slot for a foreign id."""
    for i in range(_TIMELINE_LEN):
        if _timeline_post_id(i) == post_id:
            return i
    return _ANCHOR_INDEX


# A card's own body, keyed on its post id so the list, the modal and the window
# agree without passing content around. Three lengths on rotation: a one-liner,
# markdown, and one long enough to clamp behind "Meer lezen".
_SHORT_MESSAGES = (
    "Kan iemand even de documentatie bijwerken?",
    "Ik kijk er vanavond naar.",
    "Goed idee, laten we dat plannen.",
    "PR staat klaar voor review.",
    "Deployment gelukt! :tada:",
    "Even afwachten wat de klant zegt.",
    "Snel opgelost, goed gedaan.",
)


def _card_slot(post_id: str) -> int:
    """A stable number per post id; its trailing digits when it has them, so
    consecutive seeded cards do not all look alike."""
    digits = "".join(c for c in post_id[-4:] if c.isdigit())
    return int(digits) if digits else sum(post_id.encode())


def _saved_post_message(post_id: str) -> str:
    # _variant_slug, not the raw prefix: an unknown slug has no copy of its own.
    slug = _variant_slug(post_id)
    if slug is not None:
        return _variant_message(slug)
    n = _card_slot(post_id)
    if n % 3 == 0:
        return _SHORT_MESSAGES[n % len(_SHORT_MESSAGES)]
    if n % 3 == 1:
        return (
            f"Update #{n}: de sprint-review staat gepland voor vrijdag. Punten op de agenda:\n\n"
            "- Demo van de nieuwe zoekfunctie\n"
            "- Terugkoppeling van het laatste "
            "[gebruikersonderzoek](https://example.localhost/doc)\n"
            "- Planning voor de volgende sprint\n\n"
            "Graag aanwezig zijn. Stuur alvast vragen door als je die hebt."
        )
    return "\n\n".join(
        f"Alinea {i + 1}: uitleg over onderdeel {n}-{i} van de architectuur." for i in range(35)
    )


def _saved_post_author(post_id: str) -> str:
    return _PEOPLE[_card_slot(post_id) % len(_PEOPLE)].id


# Ids keep the devtools.fake_files prefixes, so a fake-mm on the account's
# base_url serves real bytes for them.
_CARD_FILES = (
    {"id": "devimgkaart01", "name": "schema.png", "mime_type": "image/png", "size": 12345},
    {"id": "devpdfkaart02", "name": "notitie.pdf", "mime_type": "application/pdf", "size": 4096},
    {"id": "devhtmlkaart03", "name": "rapport.html", "mime_type": "text/html", "size": 8192},
)


def _saved_post_file(post_id: str) -> dict[str, Any] | None:
    n = _card_slot(post_id)
    if n % 7:
        return None
    return _CARD_FILES[(n // 7) % len(_CARD_FILES)]


def _timeline_post(index: int, channel_id: str) -> dict[str, Any]:
    message = (
        _THREAD_ROOT_MESSAGE if index == _THREAD_ROOT_INDEX else f"Dev-mock kanaalbericht {index}"
    )
    post_id = _timeline_post_id(index)
    create_at = _TIMELINE_BASE_MS + index * _TIMELINE_STEP_MS
    return {
        "id": post_id,
        "channel_id": channel_id,
        "user_id": _PEOPLE[index % len(_PEOPLE)].id,
        "message": message,
        "create_at": create_at,
        "root_id": "",
        "metadata": _metadata(
            post_id, create_at, _TIMELINE_FILES.get(index), _TIMELINE_REACTIONS.get(index, ())
        ),
        "reply_count": _TIMELINE_REPLIES.get(index, 0),
    }


# A synthetic thread long enough to overflow the modal's scrollport. A reply
# card gets the requested post mid-thread (5 before, 5 after) - a real GET
# /posts/{id}/thread returns the whole thread regardless of which post you ask
# for - and a root card gets it at the head, where its own card says it sits.
_THREAD_SIZE = 11
_THREAD_ANCHOR_POS = 5
_THREAD_BASE_MS = 1_750_100_000_000
_THREAD_STEP_MS = 45_000


def _thread_slot_id(pos: int) -> str:
    return _mmid(f"devthread{pos}")


def _thread_slot_message(pos: int, anchor_pos: int, saved_post_id: str) -> str:
    """The card's own reply keeps the body the list showed for it."""
    if pos == anchor_pos:
        return _saved_post_message(saved_post_id)
    return f"Dev-mock threadbericht {pos}"


def _timeline_neighbour_thread(post_id: str) -> dict[str, Any] | None:
    """The thread of a channel post that is not the card's own root.

    Only these carry a reply_count in the window, so only these can be
    unfolded; anything else falls through to the card's own long thread.
    """
    for index, replies in _TIMELINE_REPLIES.items():
        if _timeline_post_id(index) != post_id:
            continue
        root = _timeline_post(index, _CHANNELS[0].id)
        posts = [root]
        for pos in range(1, replies + 1):
            rid = _mmid(f"devnb{index}x{pos}")
            create_at = root["create_at"] + pos * 30_000
            posts.append(
                {
                    "id": rid,
                    "channel_id": _CHANNELS[0].id,
                    "user_id": _PEOPLE[pos % len(_PEOPLE)].id,
                    "message": f"Dev-mock antwoord {pos} op kanaalbericht {index}",
                    "create_at": create_at,
                    "root_id": root["id"],
                    "metadata": _metadata(rid, create_at, None, ()),
                }
            )
        return _post_list(posts)
    return None


def _post_list(posts: list[dict[str, Any]]) -> dict[str, Any]:
    """A PostList in MM's own shape: `order` names the window, `posts` keys it."""
    return {"order": [p["id"] for p in posts], "posts": {p["id"]: p for p in posts}}


# The thread shapes a tester has to be able to reach, as (replies, saved_pos):
# how many replies the thread has, and which of them is the saved post - 0 for a
# card saved on the root itself. Every shape the channel window can draw is one
# entry here, and dev-seed builds one card per entry.
CONTEXT_VARIANTS: dict[str, tuple[int, int]] = {
    "root-many": (10, 0),
    "reply-many": (10, 5),
    "root-one": (1, 0),
    "reply-only": (1, 1),
    "no-thread": (0, 0),
}

VARIANT_POST_ID_PREFIX = "dev-variant-"

# What each variant card says, so a tester reads what the panel below it should
# be doing. The counts come from CONTEXT_VARIANTS, so a card cannot describe a
# case the panel does not draw.
_VARIANT_CARDS: dict[str, tuple[str, str]] = {
    "root-many": (
        "Variant 1 - bewaard bericht is de start van een thread",
        "In het kanaalvenster staat dit bericht op zijn eigen plek in het kanaal,"
        " omkaderd, met daaronder een rij '{folded} antwoorden'. Die rij klapt de"
        " antwoorden ingesprongen open en weer dicht.",
    ),
    "reply-many": (
        "Variant 2 - bewaard bericht is een antwoord tussen meer antwoorden",
        "Het kanaalvenster toont eerst de threadstart, daaronder dit antwoord"
        " (ingesprongen en omkaderd), en dan een rij '{folded} andere antwoorden'"
        " voor de rest van de thread.",
    ),
    "root-one": (
        "Variant 3 - bewaard bericht is de start van een thread met een enkel antwoord",
        "Hetzelfde als variant 1, maar met een thread van precies een antwoord:"
        " de rij eronder staat in het enkelvoud, '{folded} antwoord'.",
    ),
    "reply-only": (
        "Variant 4 - bewaard bericht is het enige antwoord in de thread",
        "Er valt niets weg te klappen, dus er is geen rij: de threadstart en dit"
        " antwoord staan allebei in beeld, meer is de thread niet.",
    ),
    "no-thread": (
        "Variant 5 - bewaard bericht heeft geen thread",
        "Een gewoon kanaalvenster: geen groep, geen inspringing en geen rij. De"
        " knop 'Toon de thread' ontbreekt hier, want er is niets om te tonen.",
    ),
}


def _variant_message(slug: str) -> str:
    title, body = _VARIANT_CARDS[slug]
    replies, saved_pos = CONTEXT_VARIANTS[slug]
    folded = replies - (1 if saved_pos else 0)
    where = (
        "op de omliggende kanaalberichten en op twee antwoorden achter de rij"
        if replies >= 3
        else "op de omliggende kanaalberichten"
    )
    return f"**{title}**\n\n{body.format(folded=folded)}\n\nBijlagen en reacties staan {where}."


def variant_card_fields(slug: str) -> dict[str, Any]:
    """The `source_data` keys that make a card ask for `slug`'s thread shape.

    dev-seed writes these verbatim, so the card and the thread the mock serves
    for it are two readings of one table rather than two guesses.
    """
    _, saved_pos = CONTEXT_VARIANTS[slug]
    return {
        "post_id": VARIANT_POST_ID_PREFIX + slug,
        # A saved reply hangs off the channel post the mock roots its thread on.
        "thread_root_id": _timeline_post_id(_THREAD_ROOT_INDEX) if saved_pos else None,
    }


def _variant_slug(post_id: str) -> str | None:
    if not post_id.startswith(VARIANT_POST_ID_PREFIX):
        return None
    slug = post_id[len(VARIANT_POST_ID_PREFIX) :]
    return slug if slug in CONTEXT_VARIANTS else None


_CHANNELS = [
    MMChannelBrief(
        id=TIMELINE_CHANNEL_ID,
        type="O",
        display_name="Town Square",
        name="town-square",
        team_id=_TEAM.id,
        last_post_at=5000,
    ),
    MMChannelBrief(
        id=_mmid("devrandom"),
        type="O",
        display_name="Random",
        name="random",
        team_id=_TEAM.id,
        last_post_at=4000,
    ),
    MMChannelBrief(
        id=_mmid("devproject"),
        type="P",
        display_name="Project X",
        name="project-x",
        team_id=_TEAM.id,
        last_post_at=3000,
    ),
    MMChannelBrief(
        id=_mmid("devnoordm"),
        type="D",
        display_name="",
        name=f"{_ME.id}__{_PEOPLE[1].id}",
        team_id="",
        last_post_at=4500,
    ),
    # `dev-` and `pro-` slugs share a prefix on purpose: two characters have to
    # narrow the typeahead instead of jumping straight to one hit.
    MMChannelBrief(
        id=_mmid("devdesign"),
        type="O",
        display_name="Design",
        name="design",
        team_id=_TEAM.id,
        last_post_at=6000,
    ),
    MMChannelBrief(
        id=_mmid("devfrontend"),
        type="O",
        display_name="Development frontend",
        name="dev-frontend",
        team_id=_TEAM.id,
        last_post_at=7000,
    ),
    MMChannelBrief(
        id=_mmid("devbackend"),
        type="O",
        display_name="Development backend",
        name="dev-backend",
        team_id=_TEAM.id,
        last_post_at=6500,
    ),
    MMChannelBrief(
        id=_mmid("devincidenten"),
        type="P",
        display_name="Incidenten",
        name="incidenten",
        team_id=_TEAM.id,
        last_post_at=8000,
    ),
    MMChannelBrief(
        id=_mmid("devaankond"),
        type="O",
        display_name="Aankondigingen",
        name="aankondigingen",
        team_id=_TEAM.id,
        last_post_at=2000,
    ),
    MMChannelBrief(
        id=_mmid("devkoffie"),
        type="O",
        display_name="Koffiehoek",
        name="koffiehoek",
        team_id=_TEAM.id,
        last_post_at=1000,
    ),
    MMChannelBrief(
        id=_mmid("devzeearend"),
        type="P",
        display_name="Project Zeearend",
        name="pro-zeearend",
        team_id=_TEAM.id,
        last_post_at=3500,
    ),
    MMChannelBrief(
        id=_mmid("devhavik"),
        type="P",
        display_name="Project Havik",
        name="pro-havik",
        team_id=_TEAM.id,
        last_post_at=3200,
    ),
    MMChannelBrief(
        id=_mmid("devopsalg"),
        type="O",
        display_name="Ops algemeen",
        name="ops-algemeen",
        team_id=_TEAM2.id,
        last_post_at=9000,
    ),
    MMChannelBrief(
        id=_mmid("devopsinc"),
        type="P",
        display_name="Ops incidenten",
        name="ops-incidenten",
        team_id=_TEAM2.id,
        last_post_at=8500,
    ),
]


# Pretend round-trip latency per Mattermost call: without it the mock answers in
# microseconds and N calls on a row read the same as one. From the environment
# rather than Settings - the production config surface should not grow a field
# for a devtools benchmark knob.
_MOCK_LATENCY_MS = int(os.environ.get("WAGGLE_DEV_MM_MOCK_LATENCY_MS", "0") or 0)


def _with_latency(cls: type) -> type:
    """Delay every coroutine the mock defines.

    On the class, not per method: a benchmark whose numbers depend on someone
    remembering to add a sleep to the next mock method is a benchmark that lies.
    Only the class's own attributes are wrapped, so the inherited real HTTP
    methods are untouched.
    """
    for name, fn in list(vars(cls).items()):
        if name.startswith("_") or not inspect.iscoroutinefunction(fn):
            continue
        setattr(cls, name, _delayed(fn))
    return cls


def _delayed(fn: Callable[..., Coroutine[Any, Any, Any]]) -> Callable[..., Any]:
    @functools.wraps(fn)
    async def inner(*args: Any, **kwargs: Any) -> Any:
        if _MOCK_LATENCY_MS:
            await asyncio.sleep(_MOCK_LATENCY_MS / 1000)
        return await fn(*args, **kwargs)

    return inner


@_with_latency
class DevMockMattermostClient(MattermostClient):
    """Duck-compatible with MattermostClient. Only the methods overridden below
    are in-memory; anything else still inherits the real HTTP call and fails
    against the unroutable dev-mock host."""

    def __init__(self, saved_root_id: str | None = None) -> None:
        super().__init__("http://dev-mock.invalid/api/v4", "dev-mock-token")
        # saved_root_id tells a reply card from a root one. It is a ref, so the
        # card still carries it; the body is not, and comes from the post id.
        self._saved_root_id = saved_root_id

    async def verify_token(self) -> MMUser:
        return _ME

    async def list_my_teams(self, ttl: float = 300.0) -> list[MMTeam]:
        return [_TEAM, _TEAM2]

    async def list_my_channels(self) -> list[MMChannelBrief]:
        return list(_CHANNELS)

    async def list_my_channel_members(self) -> dict[str, int]:
        return {c.id: c.last_post_at for c in _CHANNELS}

    async def get_channel(self, channel_id: str, ttl: float = 3600.0) -> MMChannel:
        # An unknown id falls back to the timeline channel, so a card whose
        # channel_id predates the mock still resolves to a team.
        brief = next((c for c in _CHANNELS if c.id == channel_id), _CHANNELS[0])
        return MMChannel(
            id=channel_id,
            name=brief.name,
            display_name=brief.display_name,
            team_id=brief.team_id,
            type=brief.type,
        )

    async def search_people(
        self, query: str, *, team_id: str | None = None, limit: int = 20
    ) -> list[MMUserAutocomplete]:
        q = query.strip().lower()
        hits = [p for p in _PEOPLE if q in p.username.lower() or q in p.display_name.lower()]
        return hits[:limit]

    async def autocomplete_users(
        self, channel_id: str, query: str, limit: int = 20
    ) -> list[MMUserAutocomplete]:
        # Channel-scoped @-mention search; the mock ignores the channel and just
        # filters the fixed people so mentions work in the composer preview.
        q = query.strip().lower()
        hits = [p for p in _PEOPLE if q in p.username.lower() or q in p.display_name.lower()]
        return hits[:limit]

    async def list_channel_members(
        self, channel_id: str, limit: int = 60
    ) -> list[MMUserAutocomplete]:
        return list(_PEOPLE[:limit])

    async def is_team_member(self, team_id: str, user_id: str) -> bool:
        return True

    async def get_user_short(self, user_id: str, ttl: float = 3600.0) -> MMUserShort:
        p = _KNOWN_USERS.get(user_id)
        if p is not None:
            return MMUserShort(id=p.id, username=p.username, display_name=p.display_name)
        return MMUserShort(id=user_id, username=user_id, display_name=user_id)

    async def get_users_by_ids(self, user_ids: list[str]) -> dict[str, dict[str, Any]]:
        # Resolves DM member names for the composer's target list; unknown ids are
        # omitted, mirroring the real client. Without this the DM channel would call
        # the un-overridden base method and hit the (unroutable) dev-mock host.
        out: dict[str, dict[str, Any]] = {}
        for uid in user_ids:
            p = _KNOWN_USERS.get(uid)
            if p is None:
                continue
            first, _, last = p.display_name.partition(" ")
            out[uid] = {
                "id": p.id,
                "username": p.username,
                "first_name": first,
                "last_name": last,
                "nickname": "",
                "last_picture_update": 0,
            }
        return out

    def _anchor_post(self, post_id: str) -> dict[str, Any]:
        # A card's saved post id comes from dev-seed or an import, so it is not on
        # the timeline; it gets the anchor slot and keeps its own id. Body and
        # author come from the id: a refs-only card carries neither.
        post = {**_timeline_post(_timeline_index(post_id), _CHANNELS[0].id), "id": post_id}
        if _is_foreign(post_id):
            post["message"] = _saved_post_message(post_id)
            post["user_id"] = _saved_post_author(post_id)
            post["metadata"] = _metadata(
                post_id, int(post["create_at"]), _saved_post_file(post_id), ()
            )
        # The card's own thread is fetched separately; a count here would only
        # duplicate it, and on a saved reply it would fold the reply onto itself.
        # Production only zeroes it for a saved reply, so the mock cannot
        # reproduce a window where the card's own root renders as a foreign one.
        post["reply_count"] = 0
        return post

    async def get_post(self, post_id: str) -> dict[str, Any]:
        return self._anchor_post(post_id)

    async def get_posts_bulk(self, post_ids: list[str]) -> dict[str, MMPost]:
        # Refs-only cards fetch their content here; synthesize a stable post
        # per id so preview lists render without a server.
        #
        # Unlike the window's copy of the anchor, this one carries the reply
        # count: it is what puts "Toon de thread" on a card.
        out: dict[str, MMPost] = {}
        for pid in post_ids:
            anchor = self._anchor_post(pid)
            replies, saved_pos = self._thread_shape(pid)
            anchor["reply_count"] = 0 if saved_pos else replies
            out[pid] = MMPost(
                id=pid,
                channel_id=str(anchor.get("channel_id") or _CHANNELS[0].id),
                user_id=str(anchor.get("user_id") or ""),
                message=str(anchor.get("message") or ""),
                create_at_ms=int(anchor.get("create_at") or 0),
                root_id=anchor.get("root_id") or None,
                reply_count=int(anchor.get("reply_count") or 0),
            )
        return out

    async def _get_team(self, team_id: str, ttl: float) -> tuple[str, str]:
        team = next((t for t in (_TEAM, _TEAM2) if t.id == team_id), _TEAM)
        return team.name, team.display_name

    async def get_channel_posts(
        self,
        channel_id: str,
        *,
        before: str | None = None,
        after: str | None = None,
        per_page: int = 5,
    ) -> dict[str, Any]:
        if before:
            start = _timeline_index(before)
            indexes = range(start - 1, max(start - 1 - per_page, -1), -1)
        elif after:
            start = _timeline_index(after)
            indexes = range(min(start + per_page, _TIMELINE_LEN - 1), start, -1)
        else:
            indexes = range(_TIMELINE_LEN - 1, max(_TIMELINE_LEN - 1 - per_page, -1), -1)
        return _post_list([_timeline_post(i, channel_id) for i in indexes])

    def _thread_shape(self, post_id: str) -> tuple[int, int]:
        """How many replies this card's thread has, and where its saved post
        sits among them. A variant card names its shape in its post id; any
        other card keeps the long thread, rooted where saved_root_id says."""
        slug = _variant_slug(post_id)
        if slug is not None:
            return CONTEXT_VARIANTS[slug]
        return _THREAD_SIZE - 1, _THREAD_ANCHOR_POS if self._saved_root_id else 0

    async def get_thread(self, post_id: str) -> dict[str, Any]:
        """The thread the requested post belongs to.

        A reply card hangs under a channel post, so the nested timeline can show
        the thread where it really starts; a root card is its own root. Replies
        get thread wording, or the two views would be indistinguishable.
        """
        neighbour = _timeline_neighbour_thread(post_id)
        if neighbour is not None:
            return neighbour

        reply_count, anchor_pos = self._thread_shape(post_id)
        if anchor_pos:
            root = _timeline_post(_THREAD_ROOT_INDEX, _CHANNELS[0].id)
        else:
            root = self._anchor_post(post_id)
        replies = []
        for pos in range(1, reply_count + 1):
            slot_id = post_id if pos == anchor_pos else _thread_slot_id(pos)
            create_at = _THREAD_BASE_MS + pos * _THREAD_STEP_MS
            replies.append(
                {
                    "id": slot_id,
                    "channel_id": _CHANNELS[0].id,
                    "user_id": _PEOPLE[pos % len(_PEOPLE)].id,
                    "message": _thread_slot_message(pos, anchor_pos, post_id),
                    "create_at": create_at,
                    "root_id": root["id"],
                    "metadata": _metadata(
                        slot_id,
                        create_at,
                        _THREAD_FILES.get(pos),
                        _THREAD_REACTIONS.get(pos, ()),
                    ),
                }
            )
        return _post_list([root, *replies])

    async def create_direct_channel(self, my_user_id: str, other_user_id: str) -> MMChannel:
        return MMChannel(
            id=_mmid("dm" + other_user_id),
            name=f"{my_user_id}__{other_user_id}",
            display_name="",
            team_id="",
            type="D",
        )

    async def create_post(
        self,
        *,
        channel_id: str,
        message: str,
        root_id: str | None = None,
        file_ids: list[str] | None = None,
        pending_post_id: str | None = None,
    ) -> MMPost:
        return MMPost(
            id=f"dev-post-{uuid.uuid4().hex[:8]}",
            channel_id=channel_id,
            user_id=_ME.id,
            message=message,
            create_at_ms=int(time.time() * 1000),
            root_id=root_id,
        )

    async def upload_file(
        self, *, channel_id: str, filename: str, content: bytes
    ) -> MMFileUploaded:
        return MMFileUploaded(
            id=f"dev-file-{uuid.uuid4().hex[:8]}",
            name=filename,
            mime_type="application/octet-stream",
            size=len(content),
        )


def install() -> None:
    """Make every client this process builds a DevMockMattermostClient.

    Called from create_app when WAGGLE_DEV_MM_MOCK is on.
    """
    set_client_factory(
        lambda *, saved_root_id=None: DevMockMattermostClient(saved_root_id=saved_root_id)
    )
