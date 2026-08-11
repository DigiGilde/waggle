"""settings shortcuts_enabled

Revision ID: 11a9ae9c1738
Revises: bbb61972ff62
Create Date: 2026-08-09 23:15:30.657628

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "11a9ae9c1738"
down_revision: Union[str, Sequence[str], None] = "bbb61972ff62"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "settings",
        sa.Column("shortcuts_enabled", sa.Boolean(), server_default="1", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("settings", "shortcuts_enabled")
