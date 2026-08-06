"""jsonb and text

Revision ID: 555e7b0d2c46
Revises: cfd9907438fe
Create Date: 2026-08-06 22:56:53.656694

The jsonb cast is not reversible in the way a type change usually is: jsonb
deduplicates repeated object keys and does not preserve key order or
whitespace. Measured: {"z":1,"a":2,"a":3} comes back as {"a": 3, "z": 1}.
Array order is preserved, which is why files and hints_seen are safe.

cards.notes and outgoing_posts.content go from an unbounded varchar to text.
Postgres stores both identically, but the catalog still names them
differently (character varying vs text), so a plain type change - no
USING needed, the on-disk representation does not move - keeps the schema
matching the model.

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "555e7b0d2c46"
down_revision: Union[str, Sequence[str], None] = "cfd9907438fe"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

COLUMNS = [
    ("outgoing_posts", "thread_baseline"),
    ("outgoing_posts", "files"),
    ("cards", "source_data"),
    ("audit_events", "detail_json"),
    ("connected_accounts", "meta"),
    ("settings", "hints_seen"),
]


def upgrade() -> None:
    """Upgrade schema."""
    for table, column in COLUMNS:
        op.execute(f"ALTER TABLE {table} ALTER COLUMN {column} TYPE jsonb USING {column}::jsonb")
    # The cast leaves the default as '[]'::json. Postgres coerces it on insert,
    # so nothing breaks, but the catalog then disagrees with the model.
    op.execute("ALTER TABLE settings ALTER COLUMN hints_seen SET DEFAULT '[]'::jsonb")
    op.execute("ALTER TABLE cards ALTER COLUMN notes TYPE text")
    op.execute("ALTER TABLE outgoing_posts ALTER COLUMN content TYPE text")


def downgrade() -> None:
    """Downgrade schema."""
    op.execute("ALTER TABLE cards ALTER COLUMN notes TYPE varchar")
    op.execute("ALTER TABLE outgoing_posts ALTER COLUMN content TYPE varchar")
    for table, column in COLUMNS:
        op.execute(f"ALTER TABLE {table} ALTER COLUMN {column} TYPE json USING {column}::json")
    op.execute("ALTER TABLE settings ALTER COLUMN hints_seen SET DEFAULT '[]'::json")
