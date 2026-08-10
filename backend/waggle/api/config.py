"""Config endpoint - pre-auth dev-login feature flag.

This router is mounted only when synthetic-auth is enabled (see
create_app); in production the endpoint is absent (404). It exists solely
to tell the pre-login page whether to render the dev-login button.
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from ..config import Settings, synthetic_user_directory
from ..schemas.config import ConfigResponse
from .deps import settings_dep

router = APIRouter(prefix="/api", tags=["config"])


@router.get("/config")
async def get_config(settings: Annotated[Settings, Depends(settings_dep)]) -> ConfigResponse:
    # Invariant: this endpoint is unauthenticated (the pre-login page needs it)
    # so it must never expose anything beyond inert frontend feature flags.
    # No secrets, version, environment string or user data - an unauthenticated
    # caller learning more than "is dev-login on" widens the recon surface.
    # The ConfigResponse return type enforces this rather than documenting
    # it: FastAPI drops any key the model does not declare.
    # This router is only mounted when synthetic-auth is on (absent in prod),
    # so dev_synthetic_auth is always true here and the persona list is
    # dev-only metadata that never reaches real users.
    return ConfigResponse(
        dev_login_available=settings.dev_synthetic_auth,
        dev_users=synthetic_user_directory(),
    )
