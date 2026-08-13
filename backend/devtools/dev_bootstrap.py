"""Create the synthetic dev-user row the passwordless login resolves to.

Lives outside the `waggle` package: a production image has no reason to carry
code that inserts a user nobody authenticated as. `sync_runner._ensure_schema`
calls it only when synthetic auth is on, which production cannot enable.
"""

from __future__ import annotations

from sqlalchemy import select

from waggle.config import DEV_SYNTHETIC_EMAIL, DEV_SYNTHETIC_OIDC_SUB
from waggle.db import session_scope
from waggle.models import User
from waggle.models.base import utcnow


async def ensure_synthetic_dev_user() -> None:
    """Insert the synthetic dev-user if it is not there yet. Idempotent."""
    async with session_scope() as s:
        existing = (
            await s.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
        ).scalar_one_or_none()
        if existing is None:
            s.add(
                User(
                    oidc_sub=DEV_SYNTHETIC_OIDC_SUB,
                    email=DEV_SYNTHETIC_EMAIL,
                    terms_accepted_at=utcnow(),
                    terms_version=1,
                )
            )
            await s.flush()
