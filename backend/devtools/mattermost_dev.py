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
import dataclasses
import functools
import inspect
import os
import re
import time
import uuid
from collections.abc import Callable, Coroutine, Iterator
from datetime import UTC, datetime
from typing import Any

from devtools.fake_files import png_bytes
from devtools.search_corpus import ARCHIVED_CHANNEL_ID, CORPUS, CorpusMessage
from waggle.integrations.mattermost import (
    POST_MARKER_PROP,
    MattermostClient,
    MMChannel,
    MMChannelBrief,
    MMChannelMembership,
    MMCustomEmoji,
    MMCustomStatus,
    MMEmojiImage,
    MMFileUploaded,
    MMPost,
    MMSidebarCategory,
    MMTeam,
    MMThreadSummary,
    MMUser,
    MMUserAutocomplete,
    MMUserShort,
    set_client_factory,
)


def _mmid(seed: str) -> str:
    """A stable, valid Mattermost-style id (26 lowercase alphanumerics) from a
    short seed. Submit-time validation (`mm_ids.MM_ID_RE`) rejects anything
    else, so the mock's channels/people must use the real id shape or a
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
# Slug and display name differ on purpose: a row that shows the slug instead of
# the display name is then visible at a glance, not only in an assertion.
_TEAM = MMTeam(id=_mmid("devteam"), name="dev", display_name="Digitale Overheid")
_TEAM2 = MMTeam(id=_mmid("devteam2"), name="ops", display_name="Beheer en Operatie")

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
_TIMELINE_REPLIES: dict[int, int] = {3: 2, 9: 7, 10: 3}

# The step between a neighbour thread's replies. Threads 9 and 10 deliberately
# use different ones: their replies then interleave in time, which is the one
# case a Postvak row's single stream can get wrong (a run that regroups instead
# of staying chronological).
_NEIGHBOUR_REPLY_STEP_MS: dict[int, int] = {10: 45_000}
_NEIGHBOUR_REPLY_STEP_DEFAULT_MS = 30_000

# Both slots are folded away unless the saved message is one of them, so these
# are the reactions and files that only a collapse row reveals.
_THREAD_FILES: dict[int, dict[str, Any]] = {
    2: {"id": "devimgthread02", **_IMAGE_FILE},
    3: {"id": "devpdfthread03", **_PDF_FILE},
}
_THREAD_REACTIONS: dict[int, tuple[str, ...]] = {2: ("rocket", "eyes"), 3: ("white_check_mark",)}

# The server's custom emoji, by name. The images are generated, so each name
# gets its own colours.
_CUSTOM_EMOJI = tuple(
    MMCustomEmoji(id=_mmid(f"devemoji{name}"), name=name)
    for name in ("partyparrot", "shipit", "waggle")
)
_CUSTOM_EMOJI_BY_NAME = {e.name: e for e in _CUSTOM_EMOJI}
_CUSTOM_EMOJI_BY_ID = {e.id: e for e in _CUSTOM_EMOJI}


def _custom_emoji_png(name: str) -> MMEmojiImage:
    return MMEmojiImage(content=png_bytes(name, 64, 64), content_type="image/png")


def _timeline_post_id(index: int) -> str:
    return _mmid(f"devctx{index}")


def _metadata(
    post_id: str, create_at: int, file: dict[str, Any] | None, emojis: tuple[str, ...]
) -> dict[str, Any]:
    """MM's post `metadata`, carrying whatever this slot was given."""
    md: dict[str, Any] = {}
    if file is not None:
        md["files"] = [file]
    reactions = [
        {
            "user_id": _REACTORS[i % len(_REACTORS)],
            "post_id": post_id,
            "emoji_name": name,
            "create_at": create_at + i,
        }
        for i, name in enumerate(emojis)
    ]
    reactions += _reaction_state.get(post_id, [])
    if reactions:
        md["reactions"] = reactions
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


_SEED_POST_RE = re.compile(r"^devseedpostch(\d{2})\d{11}$")


def seed_post_id(n: int, channel_id: str) -> str:
    """The post id of dev-seed card `n` in one of the mock's channels. It is
    shaped like Mattermost's own, because the API refuses any other, and it
    names its channel, so the mock can answer with that one."""
    idx = next(i for i, c in enumerate(_CHANNELS) if c.id == channel_id)
    return f"devseedpostch{idx:02d}{n:011d}"


def _card_slot(post_id: str) -> int:
    """A stable number per post id; its trailing digits when it has them, so
    consecutive seeded cards do not all look alike."""
    digits = "".join(c for c in post_id[-4:] if c.isdigit())
    return int(digits) if digits else sum(post_id.encode())


def _foreign_post_channel(post_id: str) -> str:
    """The channel a foreign (card-owned) post id names (see seed_post_id), or
    Town Square for any other id or an out-of-range index."""
    m = _SEED_POST_RE.match(post_id)
    if m:
        idx = int(m.group(1))
        if 0 <= idx < len(_CHANNELS):
            return _CHANNELS[idx].id
    return _CHANNELS[0].id


def dev_channels() -> tuple[MMChannelBrief, ...]:
    """The mock's fixed channel set, so dev-seed can spread cards across it
    without reaching into this module's private list."""
    return tuple(_CHANNELS)


def dev_teams() -> tuple[MMTeam, ...]:
    """The mock's teams, so fake-mm can serve an icon for one of them without
    reaching into this module's private names."""
    return (_TEAM, _TEAM2)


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
            "Graag aanwezig zijn, @noor en @alex. Stuur alvast vragen door als je die hebt."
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
        # Neighbour threads only exist for Town Square (see
        # _timeline_neighbour_thread, which always roots them there): a
        # non-Town-Square window must not offer an unfold it cannot serve.
        "reply_count": _TIMELINE_REPLIES.get(index, 0) if channel_id == _CHANNELS[0].id else 0,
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
            step = _NEIGHBOUR_REPLY_STEP_MS.get(index, _NEIGHBOUR_REPLY_STEP_DEFAULT_MS)
            create_at = root["create_at"] + pos * step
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
        return _post_list([*posts, *_created_replies(root["id"])])
    return None


def _post_list(posts: list[dict[str, Any]]) -> dict[str, Any]:
    """A PostList in MM's own shape: `order` names the window, `posts` keys it."""
    return {"order": [p["id"] for p in posts], "posts": {p["id"]: p for p in posts}}


def _created_replies(root_id: str) -> list[dict[str, Any]]:
    """Posts this process created under `root_id`, oldest last. Both thread
    paths need them: get_thread returns early for a timeline neighbour, and a
    merge in only one of the two made a sent reply come back from one kind of
    thread and vanish from the other."""
    return sorted(
        (p for p in _created_posts.values() if p["root_id"] == root_id),
        key=lambda p: p["create_at"],
    )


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


def variant_post_id(slug: str) -> str:
    return _mmid(f"devvariant{slug.replace('-', '')}")


_VARIANT_SLUGS = {variant_post_id(slug): slug for slug in CONTEXT_VARIANTS}

# What each variant card says, so a tester reads what the panel below it should
# be doing. The counts come from CONTEXT_VARIANTS, so a card cannot describe a
# case the panel does not draw.
_VARIANT_CARDS: dict[str, tuple[str, str]] = {
    "root-many": (
        "Variant 1 - bewaard bericht is de start van een thread",
        (
            "In het kanaalvenster staat dit bericht op zijn eigen plek in het kanaal,"
            " omkaderd, met daaronder een rij '{folded} antwoorden'. Die rij klapt de"
            " antwoorden ingesprongen open en weer dicht."
        ),
    ),
    "reply-many": (
        "Variant 2 - bewaard bericht is een antwoord tussen meer antwoorden",
        (
            "Het kanaalvenster toont eerst de threadstart, daaronder dit antwoord"
            " (ingesprongen en omkaderd), en dan een rij '{folded} andere antwoorden'"
            " voor de rest van de thread."
        ),
    ),
    "root-one": (
        "Variant 3 - bewaard bericht is de start van een thread met een enkel antwoord",
        (
            "Hetzelfde als variant 1, maar met een thread van precies een antwoord:"
            " de rij eronder staat in het enkelvoud, '{folded} antwoord'."
        ),
    ),
    "reply-only": (
        "Variant 4 - bewaard bericht is het enige antwoord in de thread",
        (
            "Er valt niets weg te klappen, dus er is geen rij: de threadstart en dit"
            " antwoord staan allebei in beeld, meer is de thread niet."
        ),
    ),
    "no-thread": (
        "Variant 5 - bewaard bericht heeft geen thread",
        (
            "Een gewoon kanaalvenster: geen groep, geen inspringing en geen rij. De"
            " knop 'Toon de thread' ontbreekt hier, want er is niets om te tonen."
        ),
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
        "post_id": variant_post_id(slug),
        # A saved reply hangs off the channel post the mock roots its thread on.
        "thread_root_id": _timeline_post_id(_THREAD_ROOT_INDEX) if saved_pos else None,
    }


def _variant_slug(post_id: str) -> str | None:
    return _VARIANT_SLUGS.get(post_id)


# total_msg_count(_root) feed unread_service.unread_count; a value equal to
# the matching _INITIAL_MEMBERSHIPS entry below means "fully read" - that is
# the point for Random/dev-frontend/Koffiehoek/pro-zeearend/ops-incidenten,
# so the Postvak also has channels that do NOT produce a row.
_CHANNELS = [
    MMChannelBrief(
        id=TIMELINE_CHANNEL_ID,
        type="O",
        display_name="Town Square",
        name="town-square",
        team_id=_TEAM.id,
        last_post_at=5000,
        total_msg_count=120,
        total_msg_count_root=90,
    ),
    MMChannelBrief(
        id=_mmid("devrandom"),
        type="O",
        display_name="Random",
        name="random",
        team_id=_TEAM.id,
        last_post_at=4000,
        total_msg_count=50,
        total_msg_count_root=40,
    ),
    MMChannelBrief(
        id=_mmid("devproject"),
        type="P",
        display_name="Project X",
        name="project-x",
        team_id=_TEAM.id,
        last_post_at=3000,
        total_msg_count=25,
        total_msg_count_root=20,
    ),
    MMChannelBrief(
        id=_mmid("devnoordm"),
        type="D",
        display_name="",
        name=f"{_ME.id}__{_PEOPLE[1].id}",
        team_id="",
        last_post_at=4500,
        total_msg_count=8,
        total_msg_count_root=8,
    ),
    MMChannelBrief(
        id=_mmid("devgroep"),
        type="G",
        display_name="",
        name="devgroepchat0123456789abcdef",
        team_id="",
        last_post_at=4200,
        total_msg_count=12,
        total_msg_count_root=10,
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
        total_msg_count=15,
        total_msg_count_root=12,
    ),
    MMChannelBrief(
        id=_mmid("devfrontend"),
        type="O",
        display_name="Development frontend",
        name="dev-frontend",
        team_id=_TEAM.id,
        last_post_at=7000,
        total_msg_count=10,
        total_msg_count_root=10,
    ),
    MMChannelBrief(
        id=_mmid("devbackend"),
        type="O",
        display_name="Development backend",
        name="dev-backend",
        team_id=_TEAM.id,
        last_post_at=6500,
        total_msg_count=18,
        total_msg_count_root=15,
    ),
    MMChannelBrief(
        id=_mmid("devincidenten"),
        type="P",
        display_name="Incidenten",
        name="incidenten",
        team_id=_TEAM.id,
        last_post_at=8000,
        total_msg_count=40,
        total_msg_count_root=35,
    ),
    MMChannelBrief(
        id=_mmid("devaankond"),
        type="O",
        display_name="Aankondigingen",
        name="aankondigingen",
        team_id=_TEAM.id,
        last_post_at=2000,
        total_msg_count=30,
        total_msg_count_root=25,
    ),
    MMChannelBrief(
        id=_mmid("devkoffie"),
        type="O",
        display_name="Koffiehoek",
        name="koffiehoek",
        team_id=_TEAM.id,
        last_post_at=1000,
        total_msg_count=5,
        total_msg_count_root=5,
    ),
    MMChannelBrief(
        id=_mmid("devzeearend"),
        type="P",
        display_name="Project Zeearend",
        name="pro-zeearend",
        team_id=_TEAM.id,
        last_post_at=3500,
        total_msg_count=22,
        total_msg_count_root=18,
    ),
    MMChannelBrief(
        id=_mmid("devhavik"),
        type="P",
        display_name="Project Havik",
        name="pro-havik",
        team_id=_TEAM.id,
        last_post_at=3200,
        total_msg_count=14,
        total_msg_count_root=11,
    ),
    MMChannelBrief(
        id=_mmid("devopsalg"),
        type="O",
        display_name="Ops algemeen",
        name="ops-algemeen",
        team_id=_TEAM2.id,
        last_post_at=9000,
        # 45 unread against a membership of 25: deeper than the window
        # (limit_after=30), so this is the channel whose loaded messages stop
        # before its newest ones do.
        total_msg_count=78,
        total_msg_count_root=70,
    ),
    MMChannelBrief(
        id=_mmid("devopsinc"),
        type="P",
        display_name="Ops incidenten",
        name="ops-incidenten",
        team_id=_TEAM2.id,
        last_post_at=8500,
        total_msg_count=9,
        total_msg_count_root=9,
    ),
]

# Left out of _CHANNELS as Mattermost leaves it out of /users/me/channels
# without include_deleted: otherwise only the membership, a lookup by id and a
# search still know it. Its history is the search corpus alone.
_ARCHIVED_CHANNEL = MMChannelBrief(
    id=ARCHIVED_CHANNEL_ID,
    type="O",
    display_name="Project Sperwer",
    name="pro-sperwer",
    team_id=_TEAM.id,
    last_post_at=500,
    delete_at=1_740_000_000_000,
    total_msg_count=5,
    total_msg_count_root=5,
)

# channel_id -> (msg_count, msg_count_root, mention_count, mention_count_root,
# last_viewed_at_ms, muted). The current-user's channel_member row, before any
# write endpoint touches it. A count below the channel's own total_msg_count*
# is what makes unread_service see something unread; equal counts mean read.
# Aankondigingen is muted with a real total/count gap *and* a mention, so it
# shows on both pages; Backend is muted without one, so it shows in Meelezen
# only.
_INITIAL_MEMBERSHIPS: dict[str, MMChannelMembership] = {
    TIMELINE_CHANNEL_ID: MMChannelMembership(
        channel_id=TIMELINE_CHANNEL_ID,
        msg_count=100,
        msg_count_root=85,
        mention_count=2,
        mention_count_root=1,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
    _mmid("devrandom"): MMChannelMembership(
        channel_id=_mmid("devrandom"),
        msg_count=50,
        msg_count_root=40,
        mention_count=0,
        mention_count_root=0,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
    _mmid("devproject"): MMChannelMembership(
        channel_id=_mmid("devproject"),
        msg_count=20,
        msg_count_root=17,
        mention_count=1,
        mention_count_root=1,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
    _mmid("devnoordm"): MMChannelMembership(
        channel_id=_mmid("devnoordm"),
        msg_count=5,
        msg_count_root=5,
        mention_count=1,
        mention_count_root=1,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
    _mmid("devgroep"): MMChannelMembership(
        channel_id=_mmid("devgroep"),
        msg_count=8,
        msg_count_root=6,
        mention_count=1,
        mention_count_root=1,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
    _mmid("devdesign"): MMChannelMembership(
        channel_id=_mmid("devdesign"),
        msg_count=10,
        msg_count_root=8,
        mention_count=0,
        mention_count_root=0,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
    _mmid("devfrontend"): MMChannelMembership(
        channel_id=_mmid("devfrontend"),
        msg_count=10,
        msg_count_root=10,
        mention_count=0,
        mention_count_root=0,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
    _mmid("devbackend"): MMChannelMembership(
        channel_id=_mmid("devbackend"),
        msg_count=15,
        msg_count_root=12,
        mention_count=0,
        mention_count_root=0,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=True,
    ),
    _mmid("devincidenten"): MMChannelMembership(
        channel_id=_mmid("devincidenten"),
        msg_count=39,
        msg_count_root=34,
        mention_count=0,
        mention_count_root=0,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
    _mmid("devaankond"): MMChannelMembership(
        channel_id=_mmid("devaankond"),
        msg_count=20,
        msg_count_root=15,
        mention_count=1,
        mention_count_root=1,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=True,
    ),
    _mmid("devkoffie"): MMChannelMembership(
        channel_id=_mmid("devkoffie"),
        msg_count=5,
        msg_count_root=5,
        mention_count=0,
        mention_count_root=0,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
    _mmid("devzeearend"): MMChannelMembership(
        channel_id=_mmid("devzeearend"),
        msg_count=22,
        msg_count_root=18,
        mention_count=0,
        mention_count_root=0,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
    _mmid("devhavik"): MMChannelMembership(
        channel_id=_mmid("devhavik"),
        msg_count=10,
        msg_count_root=8,
        mention_count=0,
        mention_count_root=0,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
    _mmid("devopsalg"): MMChannelMembership(
        channel_id=_mmid("devopsalg"),
        msg_count=30,
        msg_count_root=25,
        mention_count=1,
        mention_count_root=1,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
    _mmid("devopsinc"): MMChannelMembership(
        channel_id=_mmid("devopsinc"),
        msg_count=9,
        msg_count_root=9,
        mention_count=0,
        mention_count_root=0,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
    ARCHIVED_CHANNEL_ID: MMChannelMembership(
        channel_id=ARCHIVED_CHANNEL_ID,
        msg_count=5,
        msg_count_root=5,
        mention_count=0,
        mention_count_root=0,
        last_viewed_at_ms=_TIMELINE_BASE_MS,
        muted=False,
    ),
}

# Sidebar categories per team. Favorites and direct_messages seed "top"
# priority (unread_service.seed_priority); the "channels" category and a
# *muted* custom category both seed "feed" - the muted one on purpose, to
# show that a favourite-shaped category does not win over its own mute.
_CATEGORIES: dict[str, tuple[MMSidebarCategory, ...]] = {
    _TEAM.id: (
        MMSidebarCategory(
            id=_mmid("catfav"),
            type="favorites",
            display_name="Favorieten",
            muted=False,
            channel_ids=(TIMELINE_CHANNEL_ID, _mmid("devdesign"), _mmid("devnoordm")),
        ),
        MMSidebarCategory(
            id=_mmid("catdms"),
            type="direct_messages",
            display_name="Directe berichten",
            muted=False,
            channel_ids=(_mmid("devgroep"),),
        ),
        MMSidebarCategory(
            id=_mmid("catchan"),
            type="channels",
            display_name="Kanalen",
            muted=False,
            channel_ids=(
                _mmid("devrandom"),
                _mmid("devfrontend"),
                _mmid("devbackend"),
                _mmid("devaankond"),
                _mmid("devkoffie"),
            ),
        ),
        MMSidebarCategory(
            id=_mmid("catproj"),
            type="custom",
            display_name="Projecten",
            muted=True,
            channel_ids=(
                _mmid("devproject"),
                _mmid("devincidenten"),
                _mmid("devzeearend"),
                _mmid("devhavik"),
            ),
            sorting="manual",
        ),
    ),
    _TEAM2.id: (
        MMSidebarCategory(
            id=_mmid("catops"),
            type="channels",
            display_name="Kanalen",
            muted=False,
            channel_ids=(_mmid("devopsalg"), _mmid("devopsinc")),
        ),
    ),
}

# Two unread threads in ONE channel, rooted on the channel-window neighbours at
# _TIMELINE_REPLIES[9] and [10] so get_thread already knows how to serve them -
# list_unread_threads only has to say which of their replies are new.
#
# Their replies interleave (30s steps against 45s ones, see
# _NEIGHBOUR_REPLY_STEP_MS) and both fall inside the channel's own unread
# window, so a preview really shows the case one row per channel has to get
# right: their unread replies land B, B, A, B, A woven through the channel
# messages.
_INITIAL_THREADS: tuple[MMThreadSummary, ...] = (
    MMThreadSummary(
        id=_timeline_post_id(9),
        reply_count=7,
        last_reply_at_ms=_TIMELINE_BASE_MS + 9 * _TIMELINE_STEP_MS + 7 * 30_000,
        # After five replies, so the two the summary calls unread are the two
        # the thread endpoint really splits off - and five read ones are more
        # than a Postvak block shows before folding them into one line.
        last_viewed_at_ms=_TIMELINE_BASE_MS + 9 * _TIMELINE_STEP_MS + 5 * 30_000,
        unread_replies=2,
        unread_mentions=1,
        is_urgent=False,
        channel_id=TIMELINE_CHANNEL_ID,
    ),
    MMThreadSummary(
        id=_timeline_post_id(10),
        reply_count=3,
        last_reply_at_ms=_TIMELINE_BASE_MS + 10 * _TIMELINE_STEP_MS + 3 * 45_000,
        last_viewed_at_ms=_TIMELINE_BASE_MS + 10 * _TIMELINE_STEP_MS,
        unread_replies=3,
        unread_mentions=0,
        is_urgent=False,
        channel_id=TIMELINE_CHANNEL_ID,
    ),
)

# Mutable, process-wide: the four write endpoints (set_post_unread,
# mark_channel_read, mark_thread_read) mutate these so a preview session sees
# its own "Klaar tot hier" clicks reflected on the next GET. A fresh
# DevMockMattermostClient is built per request (see install()), so this state
# cannot live on the instance.
_membership_state: dict[str, MMChannelMembership] = dict(_INITIAL_MEMBERSHIPS)
_thread_state: list[MMThreadSummary] = list(_INITIAL_THREADS)
# Reactions the preview session itself made, per post id. Same reason as the
# two above: they have to survive the next GET to be worth looking at.
_reaction_state: dict[str, list[dict[str, Any]]] = {}

# Threads the preview session followed or unfollowed, by root post id.
_follow_state: dict[str, bool] = {}

# Saved (flagged) posts per user, so promoting from the Postvak round-trips.
_saved_state: dict[str, set[str]] = {}

# Posts create_post has actually written, keyed by id. Same reason as the
# state above: a reply sent in the preview must come back from a later
# get_thread/get_unread_posts/get_post, not vanish into the void.
_created_posts: dict[str, dict[str, Any]] = {}


_custom_status: MMCustomStatus | None = None


def reset_dev_mock_state() -> None:
    """Restore the mutable channel/thread state to its seed values. Tests
    need this - the module-level dicts outlive any one test."""
    global _membership_state, _thread_state, _custom_status
    _membership_state = dict(_INITIAL_MEMBERSHIPS)
    _custom_status = None
    _thread_state = list(_INITIAL_THREADS)
    _reaction_state.clear()
    _created_posts.clear()
    _follow_state.clear()


def _channel_by_id(channel_id: str) -> MMChannelBrief | None:
    return next((c for c in (*_CHANNELS, _ARCHIVED_CHANNEL) if c.id == channel_id), None)


# Ids for the synthetic posts get_unread_posts hands back around a channel's
# read cursor: "devu<channel index><n|p><offset from the cursor>". n/p keeps
# the offset's sign out of the numeric run, so _parse_unread_post_id can read
# it back with a plain regex instead of guessing where a minus sign went.
_UNREAD_POST_RE = re.compile(r"^devu(\d+)([np])(\d+)")


def _unread_post_id(channel_id: str, pos: int) -> str:
    idx = next(i for i, c in enumerate(_CHANNELS) if c.id == channel_id)
    return _mmid(f"devu{idx}{'n' if pos < 0 else 'p'}{abs(pos)}")


def _parse_unread_post_id(post_id: str) -> tuple[str, int] | None:
    """Decode a get_unread_posts-synthesized id back to (channel_id, pos).
    None for any other id - a real timeline/card id, or garbage a caller
    passed by hand."""
    m = _UNREAD_POST_RE.match(post_id)
    if m is None:
        return None
    idx = int(m.group(1))
    if idx >= len(_CHANNELS):
        return None
    pos = int(m.group(3))
    return _CHANNELS[idx].id, (-pos if m.group(2) == "n" else pos)


# An attachment every few messages, so the Postvak shows one without having to
# be talked into it: the stream drew no attachments at all for a while and the
# mock had none to catch it with.
_UNREAD_FILES: dict[int, dict[str, Any]] = {
    2: {"id": "devimgpostvak02", **_IMAGE_FILE},
    3: {"id": "devpdfpostvak03", **_PDF_FILE},
    5: {"id": "devhtmlpostvak05", "name": "rapport.html", "mime_type": "text/html", "size": 8192},
}

# The first unread post in every channel uses a custom emoji, in its text and
# as a reaction.
_UNREAD_CUSTOM_EMOJI_POS = 1
_UNREAD_REACTIONS: dict[int, tuple[str, ...]] = {_UNREAD_CUSTOM_EMOJI_POS: ("partyparrot",)}

# A bot post with an empty message and everything in a message attachment, the
# shape Bouwmeester's parliamentary alerts take.
_BOT_ATTACHMENT_POS = 4
_BOT_ATTACHMENT = {
    "fallback": "Verslag: rondetafelgesprek over digitale inclusie",
    "color": "#1F6FB2",
    "pretext": "**VERSLAG VAN EEN HOORZITTING / RONDETAFELGESPREK** · 11 juni",
    "title": ":memo: Verslag van een rondetafelgesprek over digitale inclusie",
    "title_link": "https://example.org/verslag",
    "text": (
        "Tag-extractie mislukt\n\n"
        "[Openen](https://example.org/verslag) · [Brondocument](https://example.org/bron)"
    ),
    "fields": [{"short": False, "title": "Gevonden op", "value": "wallet"}],
    "footer": "Verslag van een hoorzitting / rondetafelgesprek · 23 september · via tkconv",
}


# Synthetic posts that root a thread Mattermost does not list as unread, by
# position from the read cursor: (replies, followed by default). The first
# unread post has one you do not follow - "Toon N antwoorden" rather than a
# block of its own. A read post behind "Toon eerdere berichten" has one you
# follow, as after answering in it once, and it has to stay folded there.
_ROOTED_THREADS: dict[int, tuple[int, bool]] = {1: (2, False), -2: (3, True)}
_ROOTED_REPLY_STEP_MS = 90_000


def _rooted_thread(root: dict[str, Any], replies: int) -> list[dict[str, Any]]:
    return [
        {
            "id": _mmid(f"{root['id'][:20]}r{pos}"),
            "channel_id": root["channel_id"],
            "user_id": root["user_id"],
            "message": f"Dev-mock antwoord {pos} onder dit bericht",
            "create_at": root["create_at"] + pos * _ROOTED_REPLY_STEP_MS,
            "root_id": root["id"],
            "metadata": {},
        }
        for pos in range(1, replies + 1)
    ]


def _make_unread_post(channel_id: str, pos: int, create_at: int) -> dict[str, Any]:
    """One synthetic post at `pos` steps from the channel's read cursor:
    negative is already-read context, positive is still unread."""
    post_id = _unread_post_id(channel_id, pos)
    state = "nog niet gelezen" if pos > 0 else "al gelezen"
    post: dict[str, Any] = {
        "id": post_id,
        "channel_id": channel_id,
        "user_id": _PEOPLE[abs(pos) % len(_PEOPLE)].id,
        "message": f"Postvak dev-bericht {pos} ({state}) in dit kanaal"
        + (", vraag voor @noor en @alex" if pos % 2 == 0 else "")
        + (" :partyparrot:" if pos == _UNREAD_CUSTOM_EMOJI_POS else ""),
        "create_at": create_at,
        "root_id": "",
        "metadata": _metadata(
            post_id, create_at, _UNREAD_FILES.get(pos), _UNREAD_REACTIONS.get(pos, ())
        ),
        "reply_count": 0,
    }
    if pos == _BOT_ATTACHMENT_POS:
        post["message"] = ""
        post["props"] = {"attachments": [_BOT_ATTACHMENT]}
    if pos in _ROOTED_THREADS:
        replies, following = _ROOTED_THREADS[pos]
        post["reply_count"] = replies
        post["last_reply_at"] = create_at + replies * _ROOTED_REPLY_STEP_MS
        post["is_following"] = _follow_state.get(post_id, following)
    return post


# Deep enough that "Toon eerdere berichten" appears and can page more than
# once: at three, the window already held every read message there was.
_READ_HISTORY_DEPTH = 120


def _synthetic_unread_posts(
    channel_id: str,
    member: MMChannelMembership,
    channel: MMChannelBrief,
    *,
    limit_before: int,
    limit_after: int,
) -> list[dict[str, Any]]:
    """Posts around the read cursor, oldest first: a little already-read
    context, then the posts unread_service says are still unread."""
    context_n = min(limit_before, _READ_HISTORY_DEPTH)
    unread_n = min(max(channel.total_msg_count_root - member.msg_count_root, 0), limit_after)
    posts = [
        _make_unread_post(channel_id, -i, member.last_viewed_at_ms - i * 60_000)
        for i in range(context_n, 0, -1)
    ]
    posts += [
        _make_unread_post(channel_id, i, member.last_viewed_at_ms + i * 60_000)
        for i in range(1, unread_n + 1)
    ]
    return posts


def _created_roots(channel_id: str) -> list[dict[str, Any]]:
    """Root posts this process wrote in `channel_id`, oldest first."""
    return sorted(
        (p for p in _created_posts.values() if p["channel_id"] == channel_id and not p["root_id"]),
        key=lambda p: p["create_at"],
    )


def _corpus_post_id(key: str) -> str:
    return _mmid(f"devzoek{key}")


_CORPUS_BY_KEY = {m.key: m for m in CORPUS}
_CORPUS_BY_ID = {_corpus_post_id(m.key): m for m in CORPUS}


def _corpus_root(message: CorpusMessage) -> CorpusMessage:
    return _CORPUS_BY_KEY[message.reply_to] if message.reply_to else message


def _corpus_replies(root: CorpusMessage) -> list[CorpusMessage]:
    return sorted((m for m in CORPUS if m.reply_to == root.key), key=lambda m: m.create_at)


def _corpus_post(message: CorpusMessage) -> dict[str, Any]:
    post_id = _corpus_post_id(message.key)
    root = _corpus_root(message)
    root_id = _corpus_post_id(root.key)
    replies = [(m.author, m.create_at) for m in _corpus_replies(root)]
    replies += [(p["user_id"], p["create_at"]) for p in _created_replies(root_id)]
    post: dict[str, Any] = {
        "id": post_id,
        "channel_id": message.channel,
        "user_id": message.author,
        "message": message.text,
        "create_at": message.create_at,
        "root_id": root_id if message.reply_to else "",
        "metadata": _metadata(post_id, message.create_at, None, ()),
        # Mattermost counts the whole thread on a reply too.
        "reply_count": len(replies),
    }
    if replies and not message.reply_to:
        mine = _ME.id in {root.author, *(author for author, _ in replies)}
        post["last_reply_at"] = max(create_at for _, create_at in replies)
        post["is_following"] = _follow_state.get(post_id, mine)
    return post


def _corpus_thread(message: CorpusMessage) -> dict[str, Any]:
    root = _corpus_root(message)
    return _post_list(
        [
            _corpus_post(root),
            *(_corpus_post(m) for m in _corpus_replies(root)),
            *_created_replies(_corpus_post_id(root.key)),
        ]
    )


def _anchor_post(post_id: str) -> dict[str, Any]:
    # A card's saved post id comes from dev-seed or an import, so it is not on
    # the timeline: it gets the anchor slot and keeps its own id. Body and
    # author come from the id: a refs-only card carries neither. A dev-seed
    # id (see seed_post_id) names its own channel, any other one defaults
    # to Town Square.
    channel_id = _foreign_post_channel(post_id) if _is_foreign(post_id) else _CHANNELS[0].id
    post = {**_timeline_post(_timeline_index(post_id), channel_id), "id": post_id}
    if _is_foreign(post_id):
        post["message"] = _saved_post_message(post_id)
        post["user_id"] = _saved_post_author(post_id)
        post["metadata"] = _metadata(post_id, int(post["create_at"]), _saved_post_file(post_id), ())
    # The card's own thread is fetched separately: a count here would only
    # duplicate it, and on a saved reply it would fold the reply onto itself.
    # Production only zeroes it for a saved reply, so the mock cannot
    # reproduce a window where the card's own root renders as a foreign one.
    post["reply_count"] = 0
    return post


def _saved_thread_replies(root_id: str) -> int:
    """How many replies get_thread puts under a card's post or a timeline one."""
    slug = _variant_slug(root_id)
    if slug is not None:
        return CONTEXT_VARIANTS[slug][0]
    if not _is_foreign(root_id):
        return _TIMELINE_REPLIES.get(_timeline_index(root_id), _THREAD_SIZE - 1)
    return _THREAD_SIZE - 1


def _saved_roots(channel_id: str, cursor: str | None) -> list[dict[str, Any]]:
    """The cards' own posts a channel's history has to hold: every one answered
    here, and the seeded one a page is asked around. Not that one in Town
    Square, where a card sits on the timeline until it is answered."""
    root_ids = {
        p["root_id"]
        for p in _created_posts.values()
        if p["channel_id"] == channel_id
        and p["root_id"]
        and p["root_id"] not in _created_posts
        and p["root_id"] not in _CORPUS_BY_ID
        and _parse_unread_post_id(p["root_id"]) is None
    }
    if (
        cursor
        and channel_id != TIMELINE_CHANNEL_ID
        and _SEED_POST_RE.match(cursor)
        and _foreign_post_channel(cursor) == channel_id
    ):
        root_ids.add(cursor)
    posts = []
    for root_id in sorted(root_ids):
        post = _anchor_post(root_id)
        written = _created_replies(root_id)
        post["reply_count"] = _saved_thread_replies(root_id) + len(written)
        if written:
            post["last_reply_at"] = written[-1]["create_at"]
            post["is_following"] = _follow_state.get(root_id, True)
        posts.append(post)
    return posts


def _channel_history(channel_id: str, cursor: str | None = None) -> list[dict[str, Any]] | None:
    """A channel's own root posts, oldest first: its part of the search corpus,
    the read history, what is still unread, what this process wrote, and the
    cards' own posts (see _saved_roots). From the read history on, the same
    posts the Postvak shows for it, so the two views agree. None for a channel
    the mock holds no membership for."""
    member = _membership_state.get(channel_id)
    channel = _channel_by_id(channel_id)
    if member is None or channel is None:
        return None
    posts = [_corpus_post(m) for m in CORPUS if m.channel == channel_id and not m.reply_to]
    if not channel.delete_at:
        posts += _synthetic_unread_posts(
            channel_id,
            member,
            channel,
            limit_before=_READ_HISTORY_DEPTH,
            limit_after=channel.total_msg_count_root,
        )
    # The synthetic posts move along with the read cursor, past a written one.
    posts += [*_saved_roots(channel_id, cursor), *_created_roots(channel_id)]
    return sorted(posts, key=lambda p: p["create_at"])


def _history_page(
    history: list[dict[str, Any]], *, before: str | None, after: str | None, per_page: int
) -> dict[str, Any]:
    """A page of `history` in Mattermost's shape: newest first, with
    `prev_post_id` naming the post before its oldest one when there is one, and
    `next_post_id` the one after its newest."""
    ids = [p["id"] for p in history]
    if before is not None:
        end = ids.index(before)
        start = max(end - per_page, 0)
    elif after is not None:
        start = ids.index(after) + 1
        end = start + per_page
    else:
        end = len(history)
        start = max(end - per_page, 0)
    page = _post_list(history[start:end][::-1])
    if page["order"] and start > 0:
        page["prev_post_id"] = ids[start - 1]
    if end < len(ids):
        page["next_post_id"] = ids[end]
    return page


# ---- Search: what a Mattermost server with its database search answers ----

_SEARCH_CAP = 100

# PostgreSQL's english.stop.
_ENGLISH_STOP = """
    i me my myself we our ours ourselves you your yours yourself yourselves he
    him his himself she her hers herself it its itself they them their theirs
    themselves what which who whom this that these those am is are was were be
    been being have has had having do does did doing a an the and but if or
    because as until while of at by for with about against between into through
    during before after above below to from up down in out on off over under
    again further then once here there when where why how all any both each few
    more most other some such no nor not only own same so than too very s t can
    will just don should now
"""
_STOP_WORDS = frozenset(_ENGLISH_STOP.split())

_WORD = r"[^\W_]+"
_URL = rf"(?P<host>{_WORD}(?:[.-]{_WORD})*\.{_WORD})(?P<path>/\S*)"
_LEXEME_RE = re.compile(rf"{_URL}|{_WORD}(?:[.-]{_WORD})*")
_PROTOCOL_RE = re.compile(r"https?://")
_HASHTAG_RE = re.compile(r"(?<!\S)#[^\W\d_][\w.-]*[^\W_]")
_SEARCH_WORD_RE = re.compile(r'-?"[^"]*"|[^\s"]+')
_MODIFIER_RE = re.compile(r"(-?)(from|in|before|after|on):(.*)", re.IGNORECASE)
# Mattermost turns these into spaces before it queries.
_SEARCH_SPECIAL_RE = re.compile(r"[<>+()~:]")


def _search_lexemes(text: str) -> list[str]:
    """The indexed words of `text`, in order. A hyphenated word counts as a
    whole and by its parts, a URL as a whole and by its host and path, and a
    dotted word (a version, an IP address) only as a whole."""
    out: list[str] = []
    for m in _LEXEME_RE.finditer(_PROTOCOL_RE.sub(" ", text.lower())):
        out.append(m[0])
        if m["host"]:
            out += [m["host"], m["path"]]
        elif "-" in m[0] and "." not in m[0]:
            out += m[0].split("-")
    return out


@dataclasses.dataclass(frozen=True)
class _SearchTerm:
    """Lexemes that have to follow one another. None is a stop word, which
    keeps its place without being compared."""

    lexemes: tuple[str | None, ...]
    prefix: bool = False

    def found_in(self, text: list[str]) -> bool:
        return any(
            all(
                want is None or (have.startswith(want) if self.prefix else have == want)
                for want, have in zip(self.lexemes, text[start:], strict=False)
            )
            for start in range(len(text) - len(self.lexemes) + 1)
        )


def _search_term(text: str, *, prefix: bool = False) -> _SearchTerm | None:
    """None when nothing but stop words or punctuation is left."""
    lexemes = [None if word in _STOP_WORDS else word for word in _search_lexemes(text)]
    while lexemes and lexemes[0] is None:
        del lexemes[0]
    while lexemes and lexemes[-1] is None:
        del lexemes[-1]
    return _SearchTerm(tuple(lexemes), prefix) if lexemes else None


@dataclasses.dataclass(frozen=True)
class _SearchQuery:
    terms: list[_SearchTerm] = dataclasses.field(default_factory=list)
    excluded: list[_SearchTerm] = dataclasses.field(default_factory=list)
    hashtags: list[str] = dataclasses.field(default_factory=list)
    # (name, negated) -> values
    modifiers: dict[tuple[str, bool], list[str]] = dataclasses.field(default_factory=dict)
    # Something other than a modifier was typed, stop words included.
    has_text: bool = False


def _split_modifiers(terms: str) -> tuple[list[str], dict[tuple[str, bool], list[str]]]:
    """The plain words of a query and its modifiers. A modifier without a value
    takes the next word: `from: sam`."""
    words: list[str] = []
    modifiers: dict[tuple[str, bool], list[str]] = {}
    rest = iter(_SEARCH_WORD_RE.findall(terms))
    for word in rest:
        m = _MODIFIER_RE.fullmatch(word)
        value = (m[3] or next(rest, "")) if m else ""
        if m and value:
            modifiers.setdefault((m[2].lower(), bool(m[1])), []).append(value)
        else:
            words.append(word)
    if ("on", False) in modifiers:
        # Mattermost ignores every other date modifier next to an `on:`.
        modifiers = {
            key: values
            for key, values in modifiers.items()
            if key == ("on", False) or key[0] in ("from", "in")
        }
    return words, modifiers


def _parse_search(terms: str) -> _SearchQuery:
    words, modifiers = _split_modifiers(terms)
    query = _SearchQuery(
        modifiers=modifiers, has_text=any(c.isalnum() for word in words for c in word)
    )
    for word in words:
        negated = word.startswith("-")
        bare = word.removeprefix("-")
        if _HASHTAG_RE.fullmatch(bare):
            # An excluded hashtag is a query of its own upstream, and an
            # invalid one: it takes nothing away.
            if not negated:
                query.hashtags.append(bare.lower())
            continue
        parts = [bare] if bare.startswith('"') else _SEARCH_SPECIAL_RE.split(bare)
        found = [_search_term(part, prefix=part.endswith("*")) for part in parts]
        (query.excluded if negated else query.terms).extend(t for t in found if t)
    return query


def _text_matches(query: _SearchQuery, message: str, *, is_or: bool) -> bool:
    """A query of only stop words or only exclusions finds nothing. Hashtags
    are looked up apart from the words, and either one is a hit."""
    if not query.has_text:
        return True
    combine = any if is_or else all
    if query.terms:
        lexemes = _search_lexemes(message)
        if combine(t.found_in(lexemes) for t in query.terms) and not any(
            t.found_in(lexemes) for t in query.excluded
        ):
            return True
    tags = {tag.lower() for tag in _HASHTAG_RE.findall(message)}
    return bool(query.hashtags) and combine(tag in tags for tag in query.hashtags)


_DAY_MS = 86_400_000


def _day_start_ms(value: str, time_zone_offset: int) -> int | None:
    """When the day `value` names starts, `time_zone_offset` seconds east of UTC."""
    try:
        day = datetime.strptime(value, "%Y-%m-%d").replace(tzinfo=UTC)
    except ValueError:
        return None
    return int(day.timestamp()) * 1000 - time_zone_offset * 1000


def _modifier_holds(
    name: str, values: list[str], post: dict[str, Any], time_zone_offset: int
) -> bool:
    if name == "from":
        return _KNOWN_USERS[post["user_id"]].username in {v.lstrip("@").lower() for v in values}
    if name == "in":
        # Across all teams Mattermost looks no channel up by its name.
        return post["channel_id"] in values
    # The last of several dates counts. Both before: and after: leave out the
    # day they name.
    start = _day_start_ms(values[-1], time_zone_offset)
    if start is None:
        return False
    if name == "before":
        return post["create_at"] < start
    if name == "after":
        return post["create_at"] >= start + _DAY_MS
    return start <= post["create_at"] < start + _DAY_MS


def _modifiers_hold(query: _SearchQuery, post: dict[str, Any], time_zone_offset: int) -> bool:
    return all(
        _modifier_holds(name, values, post, time_zone_offset) != negated
        for (name, negated), values in query.modifiers.items()
    )


def _searchable_posts(*, include_archived: bool) -> Iterator[dict[str, Any]]:
    """Roots and replies of every channel I am a member of."""
    for channel in (*_CHANNELS, _ARCHIVED_CHANNEL):
        if channel.delete_at and not include_archived:
            continue
        yield from _channel_history(channel.id) or ()
        yield from (_corpus_post(m) for m in CORPUS if m.channel == channel.id and m.reply_to)
        yield from (
            p for p in _created_posts.values() if p["channel_id"] == channel.id and p["root_id"]
        )


def _apply_read_progress(channel_id: str, read_through: int) -> None:
    """Catch a channel's cursor up by `read_through` synthetic unread posts
    (a no-op at 0): fewer posts stay unread and the cursor moves forward.
    Close enough to set_post_unread's real effect for a preview to show that
    pressing "Klaar tot hier" did something.

    `channel_id` must be one `_parse_unread_post_id` returned - that already
    checked it against _CHANNELS, so the lookups below cannot miss."""
    if read_through <= 0:
        return
    member = _membership_state[channel_id]
    channel = next(c for c in _CHANNELS if c.id == channel_id)
    unread_root = max(channel.total_msg_count_root - member.msg_count_root, 0)
    unread_all = max(channel.total_msg_count - member.msg_count, 0)
    delta_root = min(read_through, unread_root)
    delta_all = min(read_through, unread_all)
    _membership_state[channel_id] = dataclasses.replace(
        member,
        msg_count=member.msg_count + delta_all,
        msg_count_root=member.msg_count_root + delta_root,
        last_viewed_at_ms=member.last_viewed_at_ms + max(delta_root, delta_all, 1) * 60_000,
    )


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

    async def list_my_channels(self, include_deleted: bool = False) -> list[MMChannelBrief]:
        return [*_CHANNELS, *([_ARCHIVED_CHANNEL] if include_deleted else [])]

    async def get_custom_status(self) -> MMCustomStatus | None:
        return _custom_status

    async def set_custom_status(self, emoji: str, text: str) -> None:
        global _custom_status
        _custom_status = MMCustomStatus(emoji, text)

    async def clear_custom_status(self) -> None:
        global _custom_status
        _custom_status = None

    # ---- Postvak: unread channels/threads, sidebar, read-cursor writes ----

    async def list_my_channel_memberships(self) -> list[MMChannelMembership]:
        return list(_membership_state.values())

    async def get_unread_posts(
        self,
        user_id: str,
        channel_id: str,
        *,
        limit_before: int = 30,
        limit_after: int = 30,
        collapsed_threads: bool = False,
    ) -> dict[str, Any]:
        member = _membership_state.get(channel_id)
        channel = _channel_by_id(channel_id)
        if member is None or channel is None or channel.delete_at:
            return _post_list([])
        posts = _synthetic_unread_posts(
            channel_id, member, channel, limit_before=limit_before, limit_after=limit_after
        )
        page = _post_list([*posts, *_created_roots(channel_id)])
        context_n = min(limit_before, _READ_HISTORY_DEPTH)
        if posts and context_n < _READ_HISTORY_DEPTH:
            page["prev_post_id"] = _unread_post_id(channel_id, -(context_n + 1))
        return page

    async def list_unread_threads(
        self, user_id: str, team_id: str
    ) -> tuple[list[MMThreadSummary], int]:
        # Only Town Square's neighbour thread exists (see _INITIAL_THREADS);
        # every other team answers as if it has none.
        if team_id != _TEAM.id:
            return [], 0
        unread = [t for t in _thread_state if t.unread_replies or t.unread_mentions]
        return unread, len(unread)

    async def list_sidebar_categories(self, user_id: str, team_id: str) -> list[MMSidebarCategory]:
        return [dataclasses.replace(c, team_id=team_id) for c in _CATEGORIES.get(team_id, ())]

    async def set_post_unread(self, user_id: str, post_id: str) -> None:
        parsed = _parse_unread_post_id(post_id)
        if parsed is None:
            return
        channel_id, pos = parsed
        _apply_read_progress(channel_id, max(pos, 0))

    async def mark_channel_read(self, user_id: str, channel_id: str) -> None:
        member = _membership_state.get(channel_id)
        if member is None:
            return
        channel = _channel_by_id(channel_id)
        _membership_state[channel_id] = dataclasses.replace(
            member,
            msg_count=channel.total_msg_count if channel else member.msg_count,
            msg_count_root=channel.total_msg_count_root if channel else member.msg_count_root,
            mention_count=0,
            mention_count_root=0,
            last_viewed_at_ms=int(time.time() * 1000),
        )

    async def mark_thread_read(
        self, user_id: str, team_id: str, thread_id: str, timestamp_ms: int
    ) -> None:
        for i, t in enumerate(_thread_state):
            if t.id == thread_id:
                _thread_state[i] = dataclasses.replace(
                    t, unread_replies=0, unread_mentions=0, last_viewed_at_ms=timestamp_ms
                )
                return

    async def set_thread_following(
        self, user_id: str, team_id: str, thread_id: str, *, following: bool
    ) -> None:
        _follow_state[thread_id] = following

    async def set_channel_auto_follow_threads(
        self, user_id: str, channel_id: str, *, enabled: bool
    ) -> None:
        member = _membership_state.get(channel_id)
        if member is not None:
            _membership_state[channel_id] = dataclasses.replace(member, auto_follow_threads=enabled)

    async def get_collapsed_threads_setting(self) -> str:
        # Always on: the preview's server always supports CRT, so the thread
        # row and priority machinery always has something to show.
        return "always_on"

    async def get_user_preference(self, user_id: str, category: str, name: str) -> str | None:
        # Never actually consulted while get_collapsed_threads_setting says
        # "always_on" (see unread_service.resolve_crt_enabled); answered
        # anyway so a direct call does not fall through to the unroutable
        # base client.
        return "on"

    async def get_team_order(self, user_id: str) -> list[str]:
        # The reverse of alphabetical, so the preview shows whose order it is.
        return [_TEAM.id, _TEAM2.id]

    # The upstream calls only: the base client's per-account cache sits on top.
    async def fetch_custom_emoji(self) -> list[MMCustomEmoji]:
        return sorted(_CUSTOM_EMOJI, key=lambda e: e.name)

    async def fetch_custom_emoji_by_name(self, name: str) -> tuple[str, MMEmojiImage] | None:
        emoji = _CUSTOM_EMOJI_BY_NAME.get(name)
        if emoji is None:
            return None
        return emoji.id, _custom_emoji_png(name)

    async def fetch_custom_emoji_image(self, emoji_id: str) -> MMEmojiImage | None:
        emoji = _CUSTOM_EMOJI_BY_ID.get(emoji_id)
        return None if emoji is None else _custom_emoji_png(emoji.name)

    async def get_channel(self, channel_id: str, ttl: float = 3600.0) -> MMChannel:
        # An unknown id falls back to the timeline channel, so a card whose
        # channel_id predates the mock still resolves to a team.
        brief = _channel_by_id(channel_id) or _CHANNELS[0]
        return MMChannel(
            id=channel_id,
            name=brief.name,
            display_name=brief.display_name,
            team_id=brief.team_id,
            type=brief.type,
            archived=bool(brief.delete_at),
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

    async def get_post(self, post_id: str) -> dict[str, Any]:
        # mm_unread_channel_read verifies the post's channel before moving the
        # cursor: a get_unread_posts id must resolve here to its real channel,
        # or "Klaar tot hier" 400s on every channel but Town Square.
        created = _created_posts.get(post_id)
        if created is not None:
            return created
        corpus = _CORPUS_BY_ID.get(post_id)
        if corpus is not None:
            return _corpus_post(corpus)
        parsed = _parse_unread_post_id(post_id)
        if parsed is not None:
            channel_id, pos = parsed
            member = _membership_state[channel_id]
            return _make_unread_post(channel_id, pos, member.last_viewed_at_ms + pos * 60_000)
        return _anchor_post(post_id)

    async def add_reaction(self, *, user_id: str, post_id: str, emoji_name: str) -> None:
        stored = _reaction_state.setdefault(post_id, [])
        if not any(r["user_id"] == user_id and r["emoji_name"] == emoji_name for r in stored):
            stored.append(
                {
                    "user_id": user_id,
                    "post_id": post_id,
                    "emoji_name": emoji_name,
                    "create_at": _TIMELINE_BASE_MS,
                }
            )

    async def remove_reaction(self, *, user_id: str, post_id: str, emoji_name: str) -> None:
        stored = _reaction_state.get(post_id, [])
        _reaction_state[post_id] = [
            r for r in stored if not (r["user_id"] == user_id and r["emoji_name"] == emoji_name)
        ]

    async def save_post(self, user_id: str, post_id: str) -> None:
        _saved_state.setdefault(user_id, set()).add(post_id)

    async def unsave_post(self, user_id: str, post_id: str) -> None:
        _saved_state.get(user_id, set()).discard(post_id)

    async def list_flagged_post_ids(self, user_id: str) -> list[str]:
        return sorted(_saved_state.get(user_id, set()))

    async def get_posts_bulk(self, post_ids: list[str]) -> dict[str, MMPost]:
        # Refs-only cards fetch their content here; synthesize a stable post
        # per id so preview lists render without a server.
        #
        # Unlike the window's copy of the anchor, this one carries the reply
        # count: it is what puts "Toon de thread" on a card.
        out: dict[str, MMPost] = {}
        for pid in post_ids:
            corpus = _CORPUS_BY_ID.get(pid)
            if corpus is not None:
                anchor = _corpus_post(corpus)
            else:
                anchor = _anchor_post(pid)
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

    async def search_posts(
        self,
        terms: str,
        *,
        is_or_search: bool = False,
        time_zone_offset: int = 0,
        include_deleted_channels: bool = True,
    ) -> dict[str, Any]:
        query = _parse_search(terms)
        if not query.has_text and not query.modifiers:
            return _post_list([])
        hits = [
            # Mattermost's search answer lacks the two thread fields.
            {k: v for k, v in post.items() if k not in ("last_reply_at", "is_following")}
            for post in _searchable_posts(include_archived=include_deleted_channels)
            if _modifiers_hold(query, post, time_zone_offset)
            and _text_matches(query, post["message"], is_or=is_or_search)
        ]
        hits.sort(key=lambda p: p["create_at"], reverse=True)
        return _post_list(hits[:_SEARCH_CAP])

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
        collapsed_threads: bool = True,
    ) -> dict[str, Any]:
        # The channel page asks without a cursor, or with one from the channel's
        # own history. So does a card's window (see _saved_roots), except one on
        # the timeline.
        cursor = before or after
        history = _channel_history(channel_id, cursor)
        if history is not None and (cursor is None or any(p["id"] == cursor for p in history)):
            return _history_page(history, before=before, after=after, per_page=per_page)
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
        corpus = _CORPUS_BY_ID.get(post_id)
        if corpus is not None:
            return _corpus_thread(corpus)
        neighbour = _timeline_neighbour_thread(post_id)
        if neighbour is not None:
            return neighbour
        parsed = _parse_unread_post_id(post_id)
        if parsed is not None:
            # Any other unread post stands alone, as Mattermost answers for a
            # post without replies: a card's synthetic thread would sit in
            # Town Square and be refused for every other channel.
            root = await self.get_post(post_id)
            rooted = _ROOTED_THREADS.get(parsed[1])
            replies = _rooted_thread(root, rooted[0]) if rooted else []
            return _post_list([root, *replies, *_created_replies(post_id)])

        reply_count, anchor_pos = self._thread_shape(post_id)
        if anchor_pos:
            root = _timeline_post(_THREAD_ROOT_INDEX, _CHANNELS[0].id)
        else:
            root = _anchor_post(post_id)
        # Replies inherit the root's channel: mm_context_thread rejects a
        # thread whose posts disagree on channel_id (expect_channel_id).
        channel_id = str(root.get("channel_id") or _CHANNELS[0].id)
        replies = []
        for pos in range(1, reply_count + 1):
            slot_id = post_id if pos == anchor_pos else _thread_slot_id(pos)
            create_at = _THREAD_BASE_MS + pos * _THREAD_STEP_MS
            replies.append(
                {
                    "id": slot_id,
                    "channel_id": channel_id,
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
        return _post_list([root, *replies, *_created_replies(str(root["id"]))])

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
        marker: str | None = None,
    ) -> MMPost:
        post_id = uuid.uuid4().hex[:26]
        create_at = int(time.time() * 1000)
        _created_posts[post_id] = {
            "id": post_id,
            "channel_id": channel_id,
            "user_id": _ME.id,
            "message": message,
            "create_at": create_at,
            "root_id": root_id or "",
            "props": {POST_MARKER_PROP: marker} if marker else {},
            "metadata": _metadata(post_id, create_at, None, ()),
        }
        return MMPost(
            id=post_id,
            channel_id=channel_id,
            user_id=_ME.id,
            message=message,
            create_at_ms=create_at,
            root_id=root_id,
        )

    async def list_new_posts(self, channel_id: str, since_ms: int) -> list[dict[str, Any]]:
        return [
            p
            for p in _created_posts.values()
            if p["channel_id"] == channel_id and p["create_at"] > since_ms
        ]

    async def find_marked_post(
        self, channel_id: str, marker: str, *, since: datetime
    ) -> MMPost | None:
        for p in _created_posts.values():
            if p["channel_id"] == channel_id and p["props"].get(POST_MARKER_PROP) == marker:
                return MMPost(
                    id=p["id"],
                    channel_id=channel_id,
                    user_id=p["user_id"],
                    message=p["message"],
                    create_at_ms=p["create_at"],
                    root_id=p["root_id"] or None,
                )
        return None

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
