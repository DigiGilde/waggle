"""oidc_sessions.last_seen_at

Revision ID: 8b41c07ad2e6
Revises: 11a9ae9c1738
Create Date: 2026-08-15
"""

import sqlalchemy as sa
from alembic import op

revision = "8b41c07ad2e6"
down_revision = "11a9ae9c1738"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "oidc_sessions",
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("oidc_sessions", "last_seen_at")
