"""text columns and a json undo state

Revision ID: 555e7b0d2c46
Revises: cfd9907438fe
Create Date: 2026-08-06 22:56:53.656694

cards.notes and outgoing_posts.content go from an unbounded varchar to text.
Postgres stores both identically, but the catalog still names them
differently (character varying vs text), so a plain type change - no USING
needed, the on-disk representation does not move - keeps the schema matching
the model.

cards.cleanup_undo_state was a varchar holding json.dumps output, so nothing
ever constrained its contents to valid JSON. A row containing anything else
aborts the cast, which is the wanted behaviour: see the pre-deploy check in
docs/deployment.md.

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "555e7b0d2c46"
down_revision: Union[str, Sequence[str], None] = "cfd9907438fe"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.execute("ALTER TABLE cards ALTER COLUMN notes TYPE text")
    op.execute("ALTER TABLE outgoing_posts ALTER COLUMN content TYPE text")
    op.execute(
        "ALTER TABLE cards ALTER COLUMN cleanup_undo_state TYPE json "
        "USING cleanup_undo_state::json"
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.execute(
        "ALTER TABLE cards ALTER COLUMN cleanup_undo_state TYPE varchar "
        "USING cleanup_undo_state::text"
    )
    op.execute("ALTER TABLE outgoing_posts ALTER COLUMN content TYPE varchar")
    op.execute("ALTER TABLE cards ALTER COLUMN notes TYPE varchar")
