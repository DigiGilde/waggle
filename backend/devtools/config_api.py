"""Config endpoint - pre-auth dev-login feature flag.

Lives outside the `waggle` package on purpose: the route exists only to drive
the dev-login button, so it must not ship in the production container image.
`create_app` mounts it only when synthetic-auth is enabled; in production the
endpoint is absent (404).

The response model is the enforcement side of the invariant in the handler
docstring: the endpoint is unauthenticated, so `ConfigResponse` must drop
anything the handler accidentally adds beyond these inert feature flags.
"""

from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from devtools.synthetic_users import synthetic_user_directory
from waggle.api.deps import settings_dep
from waggle.config import Settings

router = APIRouter(tags=["auth"])


class DevUser(BaseModel):
    key: str
    name: str


class ConfigResponse(BaseModel):
    dev_login_available: bool
    dev_users: list[DevUser]


@router.get("/config")
async def get_config(settings: Annotated[Settings, Depends(settings_dep)]) -> ConfigResponse:
    """Whether this deployment offers the development login, and to whom.

    Present only when synthetic auth is on. A production deployment does not
    mount this router at all, so a client that gets a 404 here is talking to
    one, and should go through the OIDC flow instead.

    Unauthenticated on purpose: the pre-login page needs it before a session
    exists. It carries nothing but inert feature flags.
    """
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
