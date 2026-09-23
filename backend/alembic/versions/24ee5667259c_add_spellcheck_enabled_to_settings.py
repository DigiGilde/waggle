"""add spellcheck_enabled to settings

Revision ID: 24ee5667259c
Revises: 0e1fc3823ae7
Create Date: 2026-09-23 16:02:00.245477

Additive and rolling-safe: a boolean with a server default.
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "24ee5667259c"
down_revision: Union[str, Sequence[str], None] = "0e1fc3823ae7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "settings",
        sa.Column("spellcheck_enabled", sa.Boolean(), server_default="1", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("settings", "spellcheck_enabled")
