"""outgoing_posts.editing_until: hold a queued post while it is being edited

Revision ID: 3c7d1e8a4f20
Revises: 7b3e9d41c2a8
Create Date: 2026-11-08 12:00:00.000000

A nullable column: metadata-only on Postgres and ignored by a server that
predates it, so the release stays rolling-safe.
"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "3c7d1e8a4f20"
down_revision: Union[str, Sequence[str], None] = "7b3e9d41c2a8"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "outgoing_posts",
        sa.Column("editing_until", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("outgoing_posts", "editing_until")
