"""New-message composer lookups: the channel/conversation targets and people
search that back the new-message TargetPicker. Account-scoped (multi-server),
never card-scoped. Only the `Target` whitelist leaves the backend.
"""

from __future__ import annotations

import re
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings
from ..integrations.mattermost import MattermostTokenInvalidError
from ..models import User
from ..schemas.mm_targets import TargetList
from ..services import mm_targets_service
from .auth import limiter

# get_mm_client_for_card is account_id-based despite its name: it resolves the
# account (scoped to the owner, status='ok') and 404s otherwise, which is the
# owner check the composer needs before any target lookup.
from .deps import db_session, get_mm_client_for_card, require_user, settings_dep
from .rate_limits import RATE_LIMITED

router = APIRouter(prefix="/mm", tags=["mattermost"])

_QUERY_PATTERN = re.compile(r"^[\w.\-+@ ]*$")
_MAX_QUERY_LEN = 64
_MIN_QUERY_LEN = 2
_TEAM_ID_PATTERN = re.compile(r"^[a-z0-9]{26}$")
_MAX_TEAM_IDS = 10


@router.get("/targets", response_model=TargetList, responses=RATE_LIMITED)
@limiter.limit("60/minute")
async def mm_targets(
    request: Request,
    account_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
    refresh: Annotated[int, Query(ge=0, le=1)] = 0,
) -> TargetList:
    """Everywhere you can send a message on one linked server.

    Channels you are a member of and conversations you already have, as a flat
    list of targets with the display names to show for them. Cached per
    account; `refresh=1` goes back to Mattermost for a fresh list, which is
    what to do after joining a channel.

    People you have never spoken to are not in here - search for them with
    `GET /api/mm/people`. 401 when the linked token no longer works, 404 when
    the account is not yours, 502 when Mattermost cannot be reached.
    Rate limit: 60/minute.
    """
    # Owner check first: a wrong-owner or unlinked account 404s here, before any
    # cache read, so a cache hit never bypasses authorization.
    client = await get_mm_client_for_card(session, settings, user.id, account_id)
    try:
        targets = await mm_targets_service.get_targets(
            client, user.id, account_id, refresh=bool(refresh)
        )
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception as e:  # noqa: BLE001 - sanitize upstream error
        raise HTTPException(
            status_code=502, detail=f"mattermost error: {type(e).__name__}"
        ) from None
    return TargetList(items=targets)


class PeopleSearchRequest(BaseModel):
    # POST body: the searched name must not land in logged request lines.
    account_id: uuid.UUID
    q: str = Field(default="", max_length=_MAX_QUERY_LEN)
    team_ids: list[Annotated[str, Field(max_length=26)]] = Field(
        default_factory=list, max_length=_MAX_TEAM_IDS
    )


@router.post("/people", response_model=TargetList, responses=RATE_LIMITED)
@limiter.limit("20/minute")
async def mm_people(
    request: Request,
    body: PeopleSearchRequest,
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> TargetList:
    """Search a linked server for people to start a conversation with.

    For the ones `GET /api/mm/targets` does not have, because you have never
    messaged them. POST, so the searched name travels in the body rather than
    in logged request lines. `q` needs at least two characters - a server
    rule, not a debounce, so a shorter query is 400 and no call is made
    upstream - and may hold letters, digits, `.`, `-`, `+`, `@` and spaces, so
    a full name works. `team_ids` is an optional list narrowing the search, at
    most ten.

    Answers the same target shape as `/api/mm/targets`, ready to be used as
    `dm_user_id`. 400 on a query that is too short or out of charset, 401 when
    the linked token no longer works, 404 when the account is not yours, 502
    when Mattermost cannot be reached. Rate limit: 20/minute.
    """
    q = body.q.strip()
    if not _QUERY_PATTERN.match(q):
        raise HTTPException(status_code=400, detail="invalid query")
    # A server contract, not a frontend debounce: no listing without at least
    # two characters, and no MM call is made below the threshold.
    if len(q) < _MIN_QUERY_LEN:
        raise HTTPException(status_code=400, detail="zoekterm is te kort (minimaal 2 tekens)")

    tids = [t for t in body.team_ids if _TEAM_ID_PATTERN.match(t)][:_MAX_TEAM_IDS]

    account_id = body.account_id

    client = await get_mm_client_for_card(session, settings, user.id, account_id)
    try:
        people = await mm_targets_service.get_people(client, q, tids)
    except MattermostTokenInvalidError:
        raise HTTPException(status_code=401, detail="mattermost token invalid") from None
    except Exception as e:  # noqa: BLE001 - sanitize upstream error
        raise HTTPException(
            status_code=502, detail=f"mattermost error: {type(e).__name__}"
        ) from None
    return TargetList(items=people)
