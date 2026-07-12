"""mark onboarding hints seen for users who already connected a server

Revision ID: c1f0a7d92b41
Revises: 8bb02837008c
Create Date: 2026-07-12

Anyone who already connected a Mattermost server has been through onboarding the
hard way. Without this they would all get the coach-marks on the first deploy.

Only rows with an empty hints_seen are touched, so re-running is a no-op and a
user who deliberately reset their hints keeps them.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c1f0a7d92b41"
down_revision: str | Sequence[str] | None = "8bb02837008c"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SEEN = '["hint.token.v1", "hint.inbox-tour.v1"]'


def upgrade() -> None:
    op.execute(
        sa.text(
            """
            UPDATE settings
               SET hints_seen = :seen
             WHERE (hints_seen IS NULL OR hints_seen = '[]')
               AND user_id IN (SELECT user_id FROM connected_accounts)
            """
        ).bindparams(seen=SEEN)
    )


def downgrade() -> None:
    op.execute(
        sa.text(
            """
            UPDATE settings
               SET hints_seen = '[]'
             WHERE hints_seen = :seen
            """
        ).bindparams(seen=SEEN)
    )
