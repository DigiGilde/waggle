"""cleanup undo state jsonb

Revision ID: 50f55d6691e4
Revises: 555e7b0d2c46
Create Date: 2026-08-06 23:29:00.581054

Unlike the six columns in the previous revision, this one was a varchar
holding json.dumps output, not a json column, so nothing ever constrained
its contents to valid JSON. A row containing anything else aborts the
cast, which is the wanted behaviour: see the pre-deploy check in
docs/deployment.md.

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "50f55d6691e4"
down_revision: Union[str, Sequence[str], None] = "555e7b0d2c46"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.execute(
        "ALTER TABLE cards ALTER COLUMN cleanup_undo_state TYPE jsonb "
        "USING cleanup_undo_state::jsonb"
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.execute(
        "ALTER TABLE cards ALTER COLUMN cleanup_undo_state TYPE varchar "
        "USING cleanup_undo_state::text"
    )
