"""New-message composer lookups: the channel/conversation targets and people
search that back the new-message TargetPicker. Account-scoped (multi-server),
never card-scoped. Only the `Target` whitelist leaves the backend.
"""

from __future__ import annotations

import re
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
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

router = APIRouter(prefix="/api/mm", tags=["mattermost"])

_QUERY_PATTERN = re.compile(r"^[\w.\-+@ ]*$")
_MAX_QUERY_LEN = 64
_MIN_QUERY_LEN = 2
_TEAM_ID_PATTERN = re.compile(r"^[a-z0-9]{26}$")
_MAX_TEAM_IDS = 10


@router.get("/targets", response_model=TargetList)
@limiter.limit("60/minute")
async def mm_targets(
    request: Request,
    account_id: Annotated[str, Query(min_length=1, max_length=36)],
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
    refresh: Annotated[int, Query(ge=0, le=1)] = 0,
) -> TargetList:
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


@router.get("/people", response_model=TargetList)
@limiter.limit("20/minute")
async def mm_people(
    request: Request,
    account_id: Annotated[str, Query(min_length=1, max_length=36)],
    session: Annotated[AsyncSession, Depends(db_session)],
    user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
    q: Annotated[str, Query(max_length=_MAX_QUERY_LEN)] = "",
    team_ids: Annotated[str, Query(max_length=512)] = "",
) -> TargetList:
    q = q.strip()
    if not _QUERY_PATTERN.match(q):
        raise HTTPException(status_code=400, detail="invalid query")
    # A server contract, not a frontend debounce: no listing without at least
    # two characters, and no MM call is made below the threshold.
    if len(q) < _MIN_QUERY_LEN:
        raise HTTPException(status_code=400, detail="zoekterm is te kort (minimaal 2 tekens)")

    tids = [t for t in team_ids.split(",") if _TEAM_ID_PATTERN.match(t)][:_MAX_TEAM_IDS]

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
