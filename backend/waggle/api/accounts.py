"""ConnectedAccount endpoints (multi-server: one row per provider+server)."""

import uuid
from typing import Annotated

import structlog
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import Settings
from ..integrations import (
    MattermostClient,
    MattermostTokenInvalidError,
)
from ..models import ConnectedAccount, User
from ..models.account import AccountProvider
from ..models.audit_event import AuditEventType
from ..schemas.account import (
    AccountCreate,
    AccountsResponse,
    AccountStatusResponse,
    AccountUpdate,
)
from ..security import mm_api_base_url, normalize_mm_base_url
from ..services import account_service, audit_service, mm_targets_service
from ..services.outgoing_files import delete_ref
from .deps import _ip_hash, db_session, require_user, settings_dep

logger = structlog.get_logger(__name__)

router = APIRouter(prefix="/accounts", tags=["linked-servers"])


def _to_status(account: ConnectedAccount) -> AccountStatusResponse:
    meta = account.meta or {}
    return AccountStatusResponse(
        id=account.id,
        provider=account.provider,
        connected=True,
        base_url=account.base_url,
        label=account_service.effective_label(account),
        status=account.status,
        status_detail=account.status_detail,
        username=meta.get("username"),
        last_verified_at=account.last_verified_at,
    )


async def _verify_token(base_url: str, token: str) -> dict:
    """Verify a token against an MM server; return the fresh identity meta.

    `base_url` is the stored clean server root; the API path is added here.
    """
    client = MattermostClient(mm_api_base_url(base_url), token)
    try:
        mm_user = await client.verify_token()
    except MattermostTokenInvalidError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Mattermost token invalid",
        ) from None
    except Exception as e:  # noqa: BLE001 - hide upstream verify-error type from client
        # A caller cannot tell an invalid token from an unreachable host when
        # both arrive as 422, so split on who is at fault. An upstream 4xx -
        # 403 on a token without the rights, 404 on a URL that is not a
        # Mattermost server - is about what we sent, and stays 422. Only a 5xx
        # or no answer at all is a gateway failure.
        # `.response.status_code` reading as in services/sync_service.py.
        upstream = getattr(getattr(e, "response", None), "status_code", None)
        client_fault = isinstance(upstream, int) and 400 <= upstream < 500
        raise HTTPException(
            status_code=(
                status.HTTP_422_UNPROCESSABLE_CONTENT
                if client_fault
                else status.HTTP_502_BAD_GATEWAY
            ),
            detail=f"Mattermost verification failed: {type(e).__name__}",
        ) from None

    meta: dict = {
        "user_id": mm_user.id,
        "username": mm_user.username,
        "display_name": mm_user.display_name,
    }

    # Ask the server what it actually accepts, rather than hardcoding a number we do
    # not own. Best-effort on purpose: /config/client can be refused on some
    # deployments, and a server that will not tell us its limits is still a server you
    # can link. The uploader then falls back to Mattermost's own default.
    try:
        limits = await client.get_client_config()
    except Exception:  # noqa: BLE001 - never fail a link over an optional probe
        return meta

    if limits.max_file_size is not None:
        meta["mm_max_file_size"] = limits.max_file_size
    meta["mm_file_attachments_enabled"] = limits.file_attachments_enabled
    return meta


@router.get("")
async def list_accounts(
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
) -> AccountsResponse:
    """Every Mattermost server this account is linked to.

    One entry per server: its label, its connection status, and the Mattermost
    username the stored token belongs to. The token itself never leaves the
    server.
    """
    accounts = await account_service.get_all_accounts(session, user.id)
    mm = [a for a in accounts if a.provider == AccountProvider.MATTERMOST]
    return AccountsResponse(accounts=[_to_status(a) for a in mm])


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_account(
    request: Request,
    body: AccountCreate,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> AccountStatusResponse:
    """Link a Mattermost server by handing over a token for it.

    The token is checked against `base_url` before anything is stored: Waggle
    calls Mattermost as you, keeps the identity it gets back, and asks the
    server what upload limits it enforces. It is then encrypted at rest and is
    never handed back. Leave `base_url` out to use the instance's default
    server.

    Either kind of token works: a personal access token, which a Mattermost
    admin has to enable, or the `MMAUTHTOKEN` session cookie, which always
    works but dies when you log out of Mattermost.

    409 when that server is already linked, 422 on a token the server rejects,
    502 when the server cannot be reached at all.
    """
    secret = settings.secret_key.get_secret_value()
    base_url = body.base_url or normalize_mm_base_url(settings.mattermost_base_url)

    meta = await _verify_token(base_url, body.token)
    if body.label:
        meta["label"] = body.label

    try:
        account = await account_service.create_account(
            session,
            user_id=user.id,
            provider=AccountProvider.MATTERMOST,
            base_url=base_url,
            token=body.token,
            secret_key=secret,
            meta=meta,
        )
    except IntegrityError:
        await session.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This Mattermost server is already connected.",
        ) from None

    await audit_service.emit_event(
        session,
        AuditEventType.MM_TOKEN_CONNECTED,
        {"provider": "mattermost", "mm_username": meta.get("username")},
        user_id=user.id,
        ip_hash=_ip_hash(request, secret),
    )
    await session.commit()
    return _to_status(account)


@router.put("/{account_id}")
async def update_account(
    request: Request,
    account_id: uuid.UUID,
    body: AccountUpdate,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> AccountStatusResponse:
    """Replace a linked server's token, rename it, or both.

    A new `token` is verified before it replaces the old one, exactly as at
    link time, and may come with a new `base_url` for a server that moved.
    A `label` on its own only renames.

    400 when the body asks for neither, 404 when the server is not yours,
    and 409/422/502 for the same reasons as linking.
    """
    if body.token is None and body.label is None:
        raise HTTPException(status_code=400, detail="nothing to update")

    secret = settings.secret_key.get_secret_value()
    account = await account_service.get_account_by_id(session, user.id, account_id)
    if account is None:
        raise HTTPException(status_code=404, detail="account not found")

    if body.token is not None:
        base_url = body.base_url or account.base_url
        meta = await _verify_token(base_url, body.token)
        if body.label is not None:
            meta["label"] = body.label
        elif account.meta and account.meta.get("label"):
            meta["label"] = account.meta["label"]
        account.base_url = base_url
        try:
            await account_service.replace_token(session, account, body.token, secret, meta)
            await session.flush()
        except IntegrityError:
            await session.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This Mattermost server is already connected.",
            ) from None
        await audit_service.emit_event(
            session,
            AuditEventType.MM_TOKEN_CONNECTED,
            {"provider": "mattermost", "mm_username": meta.get("username")},
            user_id=user.id,
            ip_hash=_ip_hash(request, secret),
        )
    else:
        await account_service.set_label(session, account, body.label)

    await session.commit()
    if body.token is not None:
        # The new token may be another Mattermost user's.
        mm_targets_service.invalidate(user.id)
    return _to_status(account)


@router.delete("/{account_id}")
async def delete_account(
    request: Request,
    account_id: uuid.UUID,
    user: Annotated[User, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> dict:
    """Unlink a server. Its cards stay; its token and cached channel list go.

    Attachments parked for that server are deleted from disk once the row is
    gone. Answers `{"deleted": false}` rather than 404 when there was nothing
    to unlink.
    """
    deleted, refs_to_purge = await account_service.delete_account_by_id(
        session, user.id, account_id
    )
    if deleted:
        await audit_service.emit_event(
            session,
            AuditEventType.MM_TOKEN_REMOVED,
            {"provider": "mattermost"},
            user_id=user.id,
            ip_hash=_ip_hash(request, settings.secret_key.get_secret_value()),
        )
    await session.commit()
    # Drop any cached target list for this user - a re-link must not serve the
    # unlinked server's channels.
    mm_targets_service.invalidate(user.id)
    # Purge parked attachments only after the DB delete commits.
    for ref in refs_to_purge:
        try:
            delete_ref(ref, user.id)
        except Exception as exc:  # noqa: BLE001 - best-effort disk purge, must not 500
            logger.warning("account.unlinked.purge_failed", ref=ref, error=str(exc))
    return {"deleted": deleted}
