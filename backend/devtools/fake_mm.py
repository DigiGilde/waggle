"""Fake Mattermost server for local multi-server preview/testing.

Dev-only tooling - lives outside the `waggle` package, never shipped. It
implements just the handful of /api/v4 endpoints Waggle's sync + card views
call, accepts ANY token (every "connect" succeeds), and dribbles random new
flagged posts over time so a connected server keeps feeding fresh cards.

Run:  uv run python -m devtools.fake_mm   (see `just fake-mm`)
Then in Waggle -> Instellingen -> Mattermost-servers add a server with
base-URL  http://<host>:18065/api/v4  and any token (e.g. "fake-token-123").
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import random
import re
import time
from typing import Any

from fastapi import FastAPI, Request, Response

from devtools.fake_files import declared_size, fixture_for, png_bytes
from devtools.mattermost_dev import dev_teams

_PORT = 18065

# Attachment kinds cycled onto ~1 in 3 generated posts. file ids follow the
# devtools.fake_files prefix convention so the /files route can serve them.
# (id prefix, filename, mime, id suffix). The `k<N>` suffix is what fake_files
# pads the content to, in kilobytes: one text file big enough to scroll, and one
# over the frontend's 1 MB preview cap, which has to stay a download.
_ATTACH_KINDS = [
    ("devhtml", "rapport.html", "text/html", ""),
    ("devimg", "schema.png", "image/png", ""),
    ("devpdf", "notitie.pdf", "application/pdf", ""),
    ("devmd", "notulen-overleg.md", "text/markdown", ""),
    ("devmd", "handboek.md", "application/octet-stream", "k400"),
    # octet-stream on purpose: what MM reports for plenty of text files, so the
    # extension-based classification gets exercised here too.
    ("devyaml", "compose.yaml", "application/octet-stream", ""),
    ("devlog", "sync-debug.log", "text/plain", "k2000"),
    # Past the frontend's 5 MB render ceiling: the preview may only offer the
    # beginning of this one.
    ("devlog", "sync-archief.log", "text/plain", "k8000"),
    ("devdocx", "notitie-beleid.docx", "application/octet-stream", ""),
    ("devodt", "brief.odt", "application/octet-stream", ""),
    ("devrtf", "memo.rtf", "application/octet-stream", ""),
    ("devpptx", "presentatie.pptx", "application/octet-stream", ""),
    ("devodp", "dia-overzicht.odp", "application/octet-stream", ""),
    ("devxlsx", "begroting.xlsx", "application/octet-stream", ""),
]
_ME = {
    "id": "fake-me",
    "username": "preview-user",
    "first_name": "Preview",
    "last_name": "Gebruiker",
    "email": "preview@fake-mm.local",
}
_TEAM = {"id": "team-fake", "name": "fake", "display_name": "Fake Werkruimte"}
_CHANNELS = [
    {
        "id": "ch-general",
        "name": "general",
        "display_name": "General",
        "team_id": _TEAM["id"],
        "type": "O",
    },
    {
        "id": "ch-random",
        "name": "random",
        "display_name": "Random",
        "team_id": _TEAM["id"],
        "type": "O",
    },
    {
        "id": "ch-dev",
        "name": "dev",
        "display_name": "Dev Team",
        "team_id": _TEAM["id"],
        "type": "O",
    },
]
_AUTHORS = [
    {"id": "u-fae", "username": "fae", "first_name": "Fae", "last_name": "Jansen"},
    {"id": "u-rik", "username": "rik", "first_name": "Rik", "last_name": "Pol"},
    {"id": "u-lea", "username": "lea", "first_name": "Lea", "last_name": "Wit"},
]
_SNIPPETS = [
    "Kun je hier even naar kijken?",
    "Documentatie is bijgewerkt, graag een review.",
    "Demo staat klaar voor vrijdag.",
    "Wie pakt dit op?",
    "Mooi werk, dit kan door.",
    "Vraag van een klant - zie thread.",
    "Reminder: standup om 10:00.",
]

# Mutable state: post_id -> post dict; and the set of flagged ids.
_posts: dict[str, dict[str, Any]] = {}
_flagged: list[str] = []
_seq = 0


def _make_post() -> str:
    global _seq
    _seq += 1
    pid = f"fakepost-{_seq:05d}"
    ch = random.choice(_CHANNELS)  # noqa: S311 - not security-sensitive
    author = random.choice(_AUTHORS)  # noqa: S311
    now_ms = int(time.time() * 1000)
    post: dict[str, Any] = {
        "id": pid,
        "channel_id": ch["id"],
        "user_id": author["id"],
        "message": f"{random.choice(_SNIPPETS)} (#{_seq})",  # noqa: S311
        "create_at": now_ms,
        "update_at": now_ms,
        "root_id": "",
        "reply_count": 0,
    }
    if _seq % 3 == 0:
        prefix, name, mime, suffix = _ATTACH_KINDS[(_seq // 3) % len(_ATTACH_KINDS)]
        fid = f"{prefix}{_seq:05d}{suffix}"
        file = {"id": fid, "name": name, "mime_type": mime, "size": declared_size(fid)}
        post["metadata"] = {"files": [file]}
    _posts[pid] = post
    _flagged.append(pid)
    return pid


def _user_short(uid: str) -> dict[str, Any]:
    for a in _AUTHORS:
        if a["id"] == uid:
            return {**a, "last_picture_update": 0}
    return {**_ME, "last_picture_update": 0}


app = FastAPI(title="fake-mm")


@app.get("/api/v4/users/me")
async def users_me() -> dict[str, Any]:
    return _ME


@app.get("/api/v4/users/{user_id}/preferences/flagged_post")
async def flagged(user_id: str) -> list[dict[str, Any]]:
    return [
        {"user_id": user_id, "category": "flagged_post", "name": pid, "value": "true"}
        for pid in _flagged
    ]


def _fabricated_post(post_id: str, index: int) -> dict[str, Any]:
    """A post for an id fake-mm never created, so dev-seeded cards show content.

    Cards are refs-only: the message, author and attachments come from this
    route, not from the seeded row. Without this every seeded card reads
    "Bericht is niet meer beschikbaar in Mattermost". Channel, author and message
    are deterministic in the id, so a card does not change on every poll.

    The attachment is picked by position rather than by that hash: hashing spread
    the kinds thinly enough that a whole page could carry no PDF and no image at
    all (measured: 9 attachments over 7 kinds, three of them missing), which
    defeats the point of a fixture you want to look at. Every second card gets
    one, cycling through the list, so the first 2N cards cover all N kinds.
    """
    seed = int(hashlib.sha256(post_id.encode()).hexdigest()[:8], 16)
    ch = _CHANNELS[seed % len(_CHANNELS)]
    author = _AUTHORS[seed % len(_AUTHORS)]
    now_ms = int(time.time() * 1000)
    post: dict[str, Any] = {
        "id": post_id,
        "channel_id": ch["id"],
        "user_id": author["id"],
        "message": _SNIPPETS[seed % len(_SNIPPETS)],
        "create_at": now_ms - (index + 1) * 60_000,
        "update_at": now_ms - (index + 1) * 60_000,
        "root_id": "",
        "reply_count": 0,
    }
    if index % 2 == 0:
        prefix, name, mime, suffix = _ATTACH_KINDS[(index // 2) % len(_ATTACH_KINDS)]
        fid = f"{prefix}{seed:05d}{suffix}"
        file = {"id": fid, "name": name, "mime_type": mime, "size": declared_size(fid)}
        post["metadata"] = {"files": [file]}
    return post


@app.post("/api/v4/posts/ids")
async def posts_ids(ids: list[str]) -> dict[str, Any]:
    posts: dict[str, Any] = {}
    for i, pid in enumerate(ids):
        posts[pid] = _posts[pid] if pid in _posts else _fabricated_post(pid, i)
    return {"order": list(ids), "posts": posts}


@app.get("/api/v4/posts/{post_id}", response_model=None)
async def post_one(post_id: str) -> Response | dict[str, Any]:
    if post_id not in _posts:
        return Response(status_code=404)
    return _posts[post_id]


@app.get("/api/v4/posts/{post_id}/thread")
async def post_thread(post_id: str) -> dict[str, Any]:
    if post_id in _posts:
        return {"order": [post_id], "posts": {post_id: _posts[post_id]}}
    # Fabricate a thread for any unknown id (e.g. dev-seed post ids) so the
    # thread UI is testable against fake-mm without matching seed data.
    now_ms = int(time.time() * 1000)
    root = {
        "id": post_id,
        "channel_id": _CHANNELS[0]["id"],
        "user_id": _AUTHORS[0]["id"],
        "message": "Root van de thread (fake-mm).",
        "create_at": now_ms - 120_000,
        "update_at": now_ms - 120_000,
        "root_id": "",
        "reply_count": 2,
    }
    posts: dict[str, Any] = {post_id: root}
    order = [post_id]
    for i in range(2):
        author = _AUTHORS[(i + 1) % len(_AUTHORS)]
        rid = f"{post_id}-reply-{i + 1}"
        posts[rid] = {
            "id": rid,
            "channel_id": _CHANNELS[0]["id"],
            "user_id": author["id"],
            "message": _SNIPPETS[i % len(_SNIPPETS)],
            "create_at": now_ms - 60_000 + i * 1000,
            "update_at": now_ms - 60_000 + i * 1000,
            "root_id": post_id,
            "reply_count": 0,
        }
        order.append(rid)
    return {"order": order, "posts": posts}


@app.post("/api/v4/users/ids")
async def users_by_ids(ids: list[str]) -> list[dict[str, Any]]:
    return [_user_short(uid) for uid in ids]


@app.get("/api/v4/users/{user_id}")
async def user_one(user_id: str) -> dict[str, Any]:
    return _user_short(user_id)


@app.get("/api/v4/channels/{channel_id}")
async def channel_one(channel_id: str) -> dict[str, Any]:
    for c in _CHANNELS:
        if c["id"] == channel_id:
            return c
    return {**_CHANNELS[0], "id": channel_id}


@app.get("/api/v4/teams/{team_id}")
async def team_one(team_id: str) -> dict[str, Any]:
    return _TEAM


@app.get("/api/v4/users/me/teams")
async def my_teams() -> list[dict[str, Any]]:
    return [_TEAM]


@app.get("/api/v4/users/me/channels")
async def my_channels() -> list[dict[str, Any]]:
    """Every channel in one call - what the bulk channel-label lookup uses.

    Without this route the card-content endpoint answers 502 and every card in
    a fake-mm preview stays a skeleton.
    """
    return list(_CHANNELS)


@app.post("/api/v4/users/{user_id}/preferences/delete")
async def unsave(user_id: str, body: list[dict[str, Any]]) -> dict[str, bool]:
    for pref in body:
        pid = pref.get("name")
        if pid in _flagged:
            _flagged.remove(pid)
    return {"status": True}


# Like the team icons below: only some people carry a photo, so a preview shows
# both a real image and nldd-avatar's initials fallback. Serving every user the
# same 1x1 transparent PNG made every avatar load successfully and render as
# nothing, which reads as a bug in the app rather than an empty fixture.
def _has_photo(user_id: str) -> bool:
    return sum(user_id.encode()) % 3 == 0


@app.get("/api/v4/users/{user_id}/image")
async def avatar(user_id: str) -> Response:
    if not _has_photo(user_id):
        return Response(status_code=404)
    return Response(content=png_bytes(user_id, width=64, height=64), media_type="image/png")


# Only the first team carries an icon, so a preview shows both an image and the
# initials fallback. Mattermost 404s a team without one, which is not an error.
_TEAM_IMAGE_IDS = {dev_teams()[0].id, _TEAM["id"]}


@app.get("/api/v4/teams/{team_id}/image")
async def team_image(team_id: str) -> Response:
    if team_id not in _TEAM_IMAGE_IDS:
        return Response(status_code=404)
    return Response(content=png_bytes(team_id, width=64, height=64), media_type="image/png")


_RANGE_RE = re.compile(r"^bytes=(\d+)-(\d*)$")


@app.get("/api/v4/files/{file_id}")
async def file_one(file_id: str, request: Request) -> Response:
    fixture = fixture_for(file_id)
    if fixture is None:
        return Response(status_code=404)
    content, content_type, filename = fixture
    headers = {
        "Content-Disposition": f'inline; filename="{filename}"',
        "Accept-Ranges": "bytes",
    }

    # Honour Range like a real Mattermost does: video scrubbing depends on it,
    # and so does the text preview, which asks for only the first few MB of a
    # big file rather than the whole thing.
    m = _RANGE_RE.match(request.headers.get("range", ""))
    if m:
        start = int(m.group(1))
        end = min(int(m.group(2)), len(content) - 1) if m.group(2) else len(content) - 1
        if start <= end:
            body = content[start : end + 1]
            headers["Content-Range"] = f"bytes {start}-{end}/{len(content)}"
            return Response(content=body, status_code=206, media_type=content_type, headers=headers)

    return Response(content=content, media_type=content_type, headers=headers)


async def _dribble() -> None:
    """Add a fresh flagged post every ~25s; occasionally unflag the oldest
    (simulates an external unsave so Waggle auto-completes that card)."""
    while True:
        await asyncio.sleep(25)
        _make_post()
        if len(_flagged) > 40:
            _flagged.pop(0)


@app.on_event("startup")
async def _startup() -> None:
    for _ in range(6):
        _make_post()
    app.state.dribbler = asyncio.create_task(_dribble())


@app.on_event("shutdown")
async def _shutdown() -> None:
    task = getattr(app.state, "dribbler", None)
    if task is not None:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


def main() -> None:
    import uvicorn

    print(  # noqa: T201 - dev tool, console output is the point
        f"\n  fake-mm on :{_PORT}\n"
        f"  In Waggle -> Instellingen -> Mattermost-servers:\n"
        f"    base-URL : http://localhost:{_PORT}/api/v4  (or http://<host>:{_PORT}/api/v4)\n"
        f"    token    : anything (>=10 chars), e.g. fake-token-123\n"
        f"  Any token works; ~6 cards now, a new one every ~25s.\n"
    )
    uvicorn.run(app, host="0.0.0.0", port=_PORT, log_level="warning")  # noqa: S104


if __name__ == "__main__":
    main()
