"""Config endpoint - pre-auth dev-login feature flag.

This router is mounted only when synthetic-auth is enabled (see
create_app); in production the endpoint is absent (404). It exists solely
to tell the pre-login page whether to render the dev-login button.
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from ..config import Settings
from .deps import settings_dep

router = APIRouter(prefix="/api", tags=["config"])


@router.get("/config")
async def get_config(settings: Annotated[Settings, Depends(settings_dep)]) -> dict:
    # Invariant: this endpoint is unauthenticated (the pre-login page needs it)
    # so it must never expose anything beyond inert frontend feature flags.
    # No secrets, version, environment string or user data - an unauthenticated
    # caller learning more than "is dev-login on" widens the recon surface.
    return {"dev_login_available": settings.dev_synthetic_auth}
