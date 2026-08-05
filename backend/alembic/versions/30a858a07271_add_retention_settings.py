"""add retention settings

Revision ID: 30a858a07271
Revises: fe3ff50e3e67
Create Date: 2026-07-25 16:09:11.206995

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "30a858a07271"
down_revision: Union[str, Sequence[str], None] = "fe3ff50e3e67"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("settings", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column(
                "retention_finished_posts_days",
                sa.Integer(),
                server_default=sa.text("90"),
                nullable=True,
            )
        )
        batch_op.add_column(
            sa.Column(
                "retention_completed_cards_days",
                sa.Integer(),
                server_default=sa.text("90"),
                nullable=True,
            )
        )

    # Existing accounts start switched off. Without this, the first nightly
    # sweep after deploy would delete every completed card older than 90 days
    # before the user has seen the setting.
    op.execute(
        sa.text(
            "UPDATE settings SET retention_finished_posts_days = NULL,"
            " retention_completed_cards_days = NULL"
        )
    )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("settings", schema=None) as batch_op:
        batch_op.drop_column("retention_completed_cards_days")
        batch_op.drop_column("retention_finished_posts_days")
