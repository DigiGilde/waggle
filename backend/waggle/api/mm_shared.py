"""The preamble every Mattermost-backed endpoint shares.

Error mapping, the caller's own Mattermost id, and the membership check that
decides whether a named channel exists for this caller at all. They live here
rather than in the first router that happened to need them: `mm_unread`,
`mm_reply`, `mm_reactions` and `mm_avatar` all speak this dialect, and a helper
four routers import is not private to one of them.
"""

from __future__ import annotations

import contextlib
from collections.abc import AsyncGenerator

from fastapi import HTTPException

from ..coercion import as_str
from ..integrations import MattermostTokenInvalidError
from ..integrations.mattermost import MattermostClient, MattermostError, MMChannelMembership
from ..mm_errors import RECONNECT_REQUIRED_DETAIL, http_from_mm_error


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
