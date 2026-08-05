"""A fake MattermostClient for local dev, so the composer works without a real
Mattermost server. Returns a small fixed set of channels + people and pretends
every send/upload succeeds. Only ever used when WAGGLE_DEV_MM_MOCK=1 (gated in
deps.get_mm_client_for_card and scheduled_runner) - never in production,
mirroring the dev-login and dev-seed boundary.
"""

from __future__ import annotations

import time
import uuid
from typing import Any

from .mattermost import (
    MattermostClient,
    MMChannel,
    MMChannelBrief,
    MMFileUploaded,
    MMPost,
    MMTeam,
    MMUser,
    MMUserAutocomplete,
    MMUserShort,
)


def _mmid(seed: str) -> str:
    """A stable, valid Mattermost-style id (26 lowercase alphanumerics) from a
    short seed. Submit-time validation (mm_targets_service's `_MM_ID_RE`) rejects
    anything else, so the mock's channels/people must use the real id shape or a
    schedule/send fails with "ongeldig kanaal-id"."""
    return (seed + "x" * 26)[:26]


_ME = MMUser(id=_mmid("devme"), username="me", display_name="Ik (dev)")
_TEAM = MMTeam(id=_mmid("devteam"), name="dev", display_name="Dev Team")

_PEOPLE = [
    MMUserAutocomplete(id=_mmid("devsam"), username="sam", display_name="Sam Vega"),
    MMUserAutocomplete(id=_mmid("devnoor"), username="noor", display_name="Noor Bakker"),
    MMUserAutocomplete(id=_mmid("devalex"), username="alex", display_name="Alex de Vries"),
]
_PEOPLE_BY_ID = {p.id: p for p in _PEOPLE}

_CHANNELS = [
    MMChannelBrief(
        id=_mmid("devtown"),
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
]


class DevMockMattermostClient(MattermostClient):
    """Duck-compatible with MattermostClient but never touches the network."""

    def __init__(self) -> None:
        super().__init__("http://dev-mock.invalid/api/v4", "dev-mock-token")

    async def verify_token(self) -> MMUser:
        return _ME

    async def list_my_teams(self, ttl: float = 300.0) -> list[MMTeam]:
        return [_TEAM]

    async def list_my_channels(self) -> list[MMChannelBrief]:
        return list(_CHANNELS)

    async def list_my_channel_members(self) -> dict[str, int]:
        return {c.id: c.last_post_at for c in _CHANNELS}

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
        p = _PEOPLE_BY_ID.get(user_id)
        if p is not None:
            return MMUserShort(id=p.id, username=p.username, display_name=p.display_name)
        return MMUserShort(id=user_id, username=user_id, display_name=user_id)

    async def get_users_by_ids(self, user_ids: list[str]) -> dict[str, dict[str, Any]]:
        # Resolves DM member names for the composer's target list; unknown ids are
        # omitted, mirroring the real client. Without this the DM channel would call
        # the un-overridden base method and hit the (unroutable) dev-mock host.
        out: dict[str, dict[str, Any]] = {}
        for uid in user_ids:
            p = _PEOPLE_BY_ID.get(uid)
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
