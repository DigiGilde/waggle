"""ConnectedAccount endpoints."""

from typing import Annotated, Literal, cast

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings
from ..integrations import (
    MattermostClient,
    MattermostTokenInvalidError,
)
from ..models import User
from ..schemas.account import AccountsResponse, AccountStatus, TokenSet
from ..services import account_service, audit_service
from .deps import _ip_hash, db_session, require_user, settings_dep

router = APIRouter(prefix="/api/accounts", tags=["accounts"])


@router.get("")
async def list_accounts(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> AccountsResponse:
    accounts = await account_service.get_all_accounts(session, user.id)
    by_provider = {a.provider: a for a in accounts}
    out: list[AccountStatus] = []
    # Public Waggle is Mattermost-only — we only expose the MM provider.
    a = by_provider.get("mattermost")
    if a is None:
        out.append(
            AccountStatus(
                provider="mattermost",
                connected=False,
                status=None,
                status_detail=None,
                username=None,
                last_verified_at=None,
            )
        )
    else:
        out.append(
            AccountStatus(
                provider="mattermost",
                connected=True,
                status=cast(Literal["ok", "expired", "error"] | None, a.status),
                status_detail=a.status_detail,
                username=a.meta.get("username") if a.meta else None,
                last_verified_at=a.last_verified_at,
            )
        )
    return AccountsResponse(accounts=out)


@router.put("/{provider}")
async def set_account(
    request: Request,
    provider: str,
    body: TokenSet,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> AccountStatus:
    if provider != "mattermost":
        raise HTTPException(status_code=400, detail="unknown provider")

    secret = settings.secret_key.get_secret_value()

    base_url = body.base_url or settings.mattermost_base_url
    client = MattermostClient(base_url, body.token)
    try:
        mm_user = await client.verify_token()
    except MattermostTokenInvalidError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Mattermost token invalid",
        ) from None
    except Exception as e:  # noqa: BLE001 - hide upstream verify-error type from client
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Mattermost verification failed: {type(e).__name__}",
        ) from None
    meta = {
        "user_id": mm_user.id,
        "username": mm_user.username,
        "display_name": mm_user.display_name,
        "base_url": base_url,
    }

    account = await account_service.set_account(
        session, user.id, provider, body.token, secret, meta
    )
    await audit_service.emit_event(
        session,
        "mm_token_connected",
        {"provider": provider, "mm_username": mm_user.username},
        user_id=user.id,
        ip_hash=_ip_hash(request, secret),
    )
    await session.commit()
    return AccountStatus(
        provider="mattermost",  # narrowed above by the != check
        connected=True,
        status=cast(Literal["ok", "expired", "error"] | None, account.status),
        status_detail=account.status_detail,
        username=meta.get("username"),
        last_verified_at=account.last_verified_at,
    )


@router.delete("/{provider}")
async def delete_account(
    request: Request,
    provider: str,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> dict:
    if provider != "mattermost":
        raise HTTPException(status_code=400, detail="unknown provider")
    deleted = await account_service.delete_account(session, user.id, provider)
    if deleted:
        await audit_service.emit_event(
            session,
            "mm_token_removed",
            {"provider": provider},
            user_id=user.id,
            ip_hash=_ip_hash(request, settings.secret_key.get_secret_value()),
        )
    await session.commit()
    return {"deleted": deleted}
