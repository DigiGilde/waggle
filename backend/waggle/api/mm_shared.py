"""The preamble every Mattermost-backed endpoint shares.

Error mapping, the caller's own Mattermost id, and the membership check that
decides whether a named channel exists for this caller at all. They live here
rather than in the first router that happened to need them: `mm_unread`,
`mm_reply`, `mm_reactions` and `mm_avatar` all speak this dialect, and a helper
four routers import is not private to one of them.
"""

from __future__ import annotations

import contextlib
import uuid
from collections.abc import AsyncGenerator

from fastapi import HTTPException

from ..coercion import as_str
from ..integrations import MattermostTokenInvalidError
from ..integrations.mattermost import (
    MattermostClient,
    MattermostError,
    MMChannelBrief,
    MMChannelMembership,
    user_display_name,
)
from ..mm_errors import RECONNECT_REQUIRED_DETAIL, http_from_mm_error
from ..services.mm_targets_service import get_group_briefs


@contextlib.asynccontextmanager
async def map_mm_errors() -> AsyncGenerator[None]:
    """Map Mattermost failures onto our own statuses, without the upstream body.

    The Postvak speaks one dialect: the read, reply and reaction endpoints share
    this helper, so a dead token has to read the same in all of them - the
    alternative is one message telling the user to reconnect while the next
    action on the same row says "token invalid".
    """
    try:
        yield
    except HTTPException:
        raise
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail=RECONNECT_REQUIRED_DETAIL) from None
    except MattermostError as e:
        raise http_from_mm_error(e) from None
    except Exception as e:  # noqa: BLE001 - sanitize upstream error to avoid leaking token/url
        raise HTTPException(
            status_code=502, detail=f"Mattermost gaf een fout terug ({type(e).__name__})."
        ) from None


async def my_mm_id(client: MattermostClient) -> str:
    me = await client.verify_token()
    return as_str(me.id)


async def membership_map(client: MattermostClient) -> dict[str, MMChannelMembership]:
    return {m.channel_id: m for m in await client.list_my_channel_memberships()}


def require_member(
    memberships: dict[str, MMChannelMembership], channel_id: str
) -> MMChannelMembership:
    """404, never 403: confirming that a channel exists is itself the leak."""
    member = memberships.get(channel_id)
    if member is None:
        raise HTTPException(status_code=404, detail="channel not found")
    return member


def dm_other(name: str, my_id: str) -> str:
    """The other participant in a DM channel name `idA__idB`; "" if not one."""
    parts = name.split("__")
    if len(parts) != 2:
        return ""
    a, b = parts
    return b if a == my_id else a


async def channel_labels(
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

    dm_others = {c.id: dm_other(c.name, my_id) for c in channels if c.type == "D"}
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
