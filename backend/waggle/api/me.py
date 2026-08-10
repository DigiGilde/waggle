"""User-data endpoints: export, import, and user-profile actions."""

import json
import logging
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Cookie, Depends, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth import ExpiredSessionError, InvalidSessionError, session_uuid, verify_session
from ..config import Settings, get_settings
from ..models import OidcSession, User
from ..models.audit_event import AuditEventType
from ..schemas.auth import MeResponse
from ..schemas.portable_data import ExportRequest, ExportResponse, ImportResponse
from ..services import (
    account_service,
    audit_service,
    crypto_bundle,
    export_service,
    mm_targets_service,
)
from ..services.import_service import perform_import
from ..services.outgoing_files import delete_ref
from .auth import build_keycloak_end_session_url, get_public_host, limiter
from .deps import _ip_hash, db_session, settings_dep
from .problems import Problem, authentication_required, payload_too_large

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/me", tags=["me"])

MAX_IMPORT_BYTES = 50 * 1024 * 1024  # 50 MB

PROBLEM_BASE = "/problems"


def require_session_problem(
    settings: Annotated[Settings, Depends(settings_dep)],
    session_cookie: Annotated[str | None, Cookie(alias="waggle_session")] = None,
) -> dict:
    """Like deps.require_session but raises Problem(401) for problem+json shape."""
    if not session_cookie:
        raise authentication_required()
    try:
        return verify_session(
            settings.secret_key.get_secret_value(),
            session_cookie,
            max_age=settings.cookie_max_age,
            secret_legacy=settings.secret_key_legacy.get_secret_value() or None,
        )
    except (ExpiredSessionError, InvalidSessionError):
        raise authentication_required() from None


async def require_user_problem(
    session: Annotated[AsyncSession, Depends(db_session)],
    _session_payload: Annotated[dict, Depends(require_session_problem)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> User:
    """Like require_user but raises Problem(401) for problem+json shape on auth failure.

    Supports both cookie payload shapes:
    - New OIDC shape: {"user_id": "<uuid>", "oidc_session_id": "<uuid>"}
    - Legacy synthetic-dev shape: {"sub": "waggle-user"} (only when
      WAGGLE_DEV_SYNTHETIC_AUTH=1)
    """
    payload = _session_payload

    if payload.get("sub") == "waggle-user":
        if not settings.dev_synthetic_auth:
            raise authentication_required()
        # Resolve the (possibly switched) dev-user, like deps.require_user does.
        from ..config import synthetic_sub_for

        user = (
            await session.execute(select(User).where(User.oidc_sub == synthetic_sub_for(payload)))
        ).scalar_one_or_none()
        if user is None:
            raise authentication_required()
        return user

    user_id = session_uuid(payload.get("user_id"))
    if user_id is None:
        raise authentication_required()

    oidc_session_id = session_uuid(payload.get("oidc_session_id"))
    if oidc_session_id is None:
        raise authentication_required()

    # Verify the OIDC session exists and belongs to the claimed user_id.
    # Mirrors the check in deps.require_user to prevent payload-swap attacks.
    from ..models import OidcSession

    oidc_session = (
        await session.execute(select(OidcSession).where(OidcSession.id == oidc_session_id))
    ).scalar_one_or_none()
    if oidc_session is None or oidc_session.user_id != user_id:
        raise authentication_required()

    user = (await session.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is None:
        raise authentication_required()
    return user


@router.post("/export")
@limiter.limit(
    "5/hour",
    exempt_when=lambda: get_settings().environment != "production",
)
async def export_data(
    request: Request,
    response: Response,
    body: ExportRequest,
    user: Annotated[User, Depends(require_user_problem)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> ExportResponse:
    bundle_model = await export_service.build_export_bundle(session, user.id)

    today = datetime.now(UTC).strftime("%Y-%m-%d")
    filename = f"waggle-export-{today}.json"

    response.headers["Cache-Control"] = "no-store"

    ip = _ip_hash(request, settings.secret_key.get_secret_value())

    if body.encrypt:
        plain_json = bundle_model.model_dump_json(exclude={"encrypted"}).encode("utf-8")
        recovery_key = crypto_bundle.generate_recovery_key()
        ciphertext_b64, nonce_b64 = crypto_bundle.encrypt_bundle_payload(plain_json, recovery_key)

        encrypted_bundle = {
            "format_version": 1,
            "encrypted": True,
            "cipher": "aes-256-gcm",
            "nonce": nonce_b64,
            "ciphertext": ciphertext_b64,
        }

        await audit_service.emit_event(
            session,
            AuditEventType.DATA_EXPORT,
            {"encrypted": True},
            user_id=user.id,
            ip_hash=ip,
        )
        await session.commit()

        return ExportResponse(
            filename=filename,
            bundle=encrypted_bundle,
            recovery_key=recovery_key,
        )

    plain_bundle_dict = json.loads(bundle_model.model_dump_json(exclude={"encrypted"}))

    await audit_service.emit_event(
        session,
        AuditEventType.DATA_EXPORT,
        {"encrypted": False},
        user_id=user.id,
        ip_hash=ip,
    )
    await session.commit()

    return ExportResponse(
        filename=filename,
        bundle=plain_bundle_dict,
        recovery_key=None,
    )


@router.post("/import")
@limiter.limit(
    "10/hour",
    exempt_when=lambda: get_settings().environment != "production",
)
async def import_data(
    request: Request,
    response: Response,
    user: Annotated[User, Depends(require_user_problem)],
    session: Annotated[AsyncSession, Depends(db_session)],
    dry_run: Annotated[bool, Query(alias="dryRun")] = False,
) -> ImportResponse:
    # Body-size guard: header first, then post-read final check.
    cl = request.headers.get("content-length")
    if cl is not None:
        try:
            if int(cl) > MAX_IMPORT_BYTES:
                raise payload_too_large(MAX_IMPORT_BYTES)
        except ValueError:
            pass

    body = await request.body()
    if len(body) > MAX_IMPORT_BYTES:
        raise payload_too_large(MAX_IMPORT_BYTES)

    response.headers["Cache-Control"] = "no-store"

    result = await perform_import(session, body, user_id=user.id, dry_run=dry_run)
    # perform_import wraps writes in a savepoint when an outer transaction is
    # already active (require_user_problem queries the session before the
    # handler runs, so this is the case under FastAPI). The savepoint releases
    # into the outer transaction; that outer transaction needs an explicit
    # commit, otherwise FastAPI's session.close() rolls everything back.
    if not dry_run:
        await session.commit()
    return result


# ---------------------------------------------------------------------------
# Terms of service acceptance
# ---------------------------------------------------------------------------


class AcceptTermsRequest(BaseModel):
    version: int = Field(ge=1, description="Terms version the user is accepting.")


@router.post("/accept-terms", response_model_exclude_unset=True)
async def accept_terms(
    request: Request,
    body: AcceptTermsRequest,
    user: Annotated[User, Depends(require_user_problem)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> MeResponse:
    """Accept the terms of service.

    Sets terms_accepted_at and terms_version on the user. Returns the updated
    /me payload so the frontend can immediately show the post-acceptance state.
    """
    accepted_at = datetime.now(UTC)
    user.terms_accepted_at = accepted_at
    user.terms_version = body.version
    await audit_service.emit_event(
        session,
        AuditEventType.TERMS_ACCEPTED,
        {"version": body.version},
        user_id=user.id,
        ip_hash=_ip_hash(request, settings.secret_key.get_secret_value()),
    )
    await session.commit()

    return MeResponse(
        authenticated=True,
        user_id=user.id,
        email=user.email,
        terms_accepted=True,
        terms_accepted_at=accepted_at.isoformat(),
    )


# ---------------------------------------------------------------------------
# Terms gate: protect endpoints that require accepted terms
# ---------------------------------------------------------------------------


async def require_terms_accepted(
    user: Annotated[User, Depends(require_user_problem)],
) -> User:
    """Dependency that blocks access when the user has not yet accepted terms.

    Raises Problem 403 with type=terms-not-accepted so the frontend can
    redirect to /welkom.
    """
    if user.terms_accepted_at is None:
        raise Problem(
            status=403,
            type_uri=f"{PROBLEM_BASE}/terms-not-accepted",
            title="Gebruiksvoorwaarden niet geaccepteerd",
            detail="Accepteer de gebruiksvoorwaarden om door te gaan.",
        )
    return user


# ---------------------------------------------------------------------------
# Account deletion
# ---------------------------------------------------------------------------


class DeleteAccountRequest(BaseModel):
    confirmation: str = Field(
        min_length=1,
        max_length=320,
        description="Must match the user's email (case-insensitive).",
    )


@router.delete("")
@limiter.limit(
    "3/hour",
    exempt_when=lambda: get_settings().environment != "production",
)
async def delete_account(
    request: Request,
    response: Response,
    body: DeleteAccountRequest,
    user: Annotated[User, Depends(require_user_problem)],
    session_payload: Annotated[dict, Depends(require_session_problem)],
    session: Annotated[AsyncSession, Depends(db_session)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> dict:
    """Delete the current user and all per-user data.

    Validates that ``confirmation`` matches the user's email (case-
    insensitive). Builds the Keycloak end-session URL before the cascade
    wipes the OIDC session, so the frontend can redirect there to also
    terminate the SSO session. Storage cleanup runs after the DB commit;
    failures there are logged but never block the response.
    """
    if body.confirmation.strip().lower() != user.email.lower():
        raise Problem(
            status=400,
            type_uri=f"{PROBLEM_BASE}/confirmation-mismatch",
            title="Bevestiging klopt niet",
            detail="Het opgegeven e-mailadres komt niet overeen met je account.",
        )

    user_id = user.id
    user_id_prefix = str(user_id)[:8]

    # Build the Keycloak end-session URL while the OIDC session still exists.
    # The synthetic-dev path has no OIDC session; fall back to None.
    # Override post_logout_redirect_uri so Keycloak lands the user on the
    # dedicated /account-verwijderd confirmation page after sign-out.
    logout_url: str | None = None
    oidc_session_id = session_payload.get("oidc_session_id")
    if oidc_session_id:
        # require_user_problem already validated this session exists and belongs
        # to the user; scalar_one is safe here.
        oidc_session = (
            await session.execute(select(OidcSession).where(OidcSession.id == oidc_session_id))
        ).scalar_one()
        logout_url = await build_keycloak_end_session_url(
            request,
            settings,
            oidc_session,
            extra_params={
                "post_logout_redirect_uri": (
                    f"{get_public_host(request, settings) or ''}/account-verwijderd"
                ),
            },
        )

    # Audit-event before delete_user so we can attach user_id; the FK is
    # ON DELETE SET NULL so the row survives the cascade with user_id=NULL
    # for system-trace purposes.
    await audit_service.emit_event(
        session,
        AuditEventType.ACCOUNT_DELETED,
        {"user_id_prefix": user_id_prefix},
        user_id=user_id,
        ip_hash=_ip_hash(request, settings.secret_key.get_secret_value()),
    )
    refs_to_purge = await account_service.delete_user(session, user_id)
    await session.commit()
    mm_targets_service.invalidate(user_id)

    # Storage cleanup is best-effort. Anything left behind is an orphan, which the
    # cleanup_runner's orphan-file sweep reaps after its TTL; failing here would mask a
    # successful deletion.
    for ref in refs_to_purge:
        try:
            delete_ref(ref, user_id)
        except Exception as exc:  # noqa: BLE001 - best-effort, never block delete
            logger.warning("account.deleted.purge_failed ref=%s err=%s", ref, exc)

    logger.info("account.deleted user_id_prefix=%s", user_id_prefix)

    response.delete_cookie(key=settings.cookie_name, path="/")
    response.headers["Cache-Control"] = "no-store"

    return {"account_deleted": True, "logout_url": logout_url}
