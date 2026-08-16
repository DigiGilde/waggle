"""add last_seen_release to settings

Revision ID: e2d10f6723fd
Revises: 98aee9976b23
Create Date: 2026-08-15 23:02:56.541597

Autogenerate also proposed dropping every type-bound CHECK constraint: alembic
filters those out of the model side of the comparison but not out of the
database side. They are removed here by hand.
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e2d10f6723fd"
down_revision: Union[str, Sequence[str], None] = "98aee9976b23"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column("settings", sa.Column("last_seen_release", sa.String(length=32), nullable=True))
    # Existing accounts see every release from August onwards; 2026.7.24 was the
    # last tag before release notes existed. A row created later keeps NULL,
    # which the frontend reads as "new user".
    op.execute("UPDATE settings SET last_seen_release = '2026.7.24'")


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("settings", "last_seen_release")
