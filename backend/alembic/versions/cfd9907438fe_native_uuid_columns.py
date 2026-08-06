"""native uuid columns

Revision ID: cfd9907438fe
Revises: 30a858a07271
Create Date: 2026-08-06 08:21:33.484668

Postgres refuses to change the type of a column a foreign key points at while
the two sides disagree, so the 13 foreign keys come off first and go back on
afterwards. DDL is transactional here: a failing cast rolls the whole revision
back, leaving no half-migrated schema.

`USING <col>::uuid` raises on a value that is not a UUID. That is deliberate -
a non-UUID identifier must stop the deploy, not be silently dropped.

The unique constraints and indexes on these columns are not touched: Postgres
rebuilds an index when its column changes type, and the composite foreign keys
need ux_cards_id_user and ux_accounts_id_user to still exist when they are
recreated.

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "cfd9907438fe"
down_revision: Union[str, Sequence[str], None] = "30a858a07271"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


FKS = [
    (
        "audit_events",
        "audit_events_user_id_fkey",
        "FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL",
    ),
    (
        "cards",
        "cards_user_id_fkey",
        "FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE",
    ),
    (
        "cards",
        "fk_cards_account_id",
        "FOREIGN KEY (account_id) REFERENCES connected_accounts(id) ON DELETE CASCADE",
    ),
    (
        "connected_accounts",
        "connected_accounts_user_id_fkey",
        "FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE",
    ),
    (
        "oidc_sessions",
        "oidc_sessions_user_id_fkey",
        "FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE",
    ),
    (
        "outgoing_posts",
        "fk_outgoing_account_user",
        "FOREIGN KEY (account_id, user_id) "
        "REFERENCES connected_accounts(id, user_id) ON DELETE CASCADE",
    ),
    (
        "outgoing_posts",
        "fk_outgoing_card_user",
        "FOREIGN KEY (card_id, user_id) REFERENCES cards(id, user_id) ON DELETE CASCADE",
    ),
    (
        "outgoing_posts",
        "fk_outgoing_posts_account_id",
        "FOREIGN KEY (account_id) REFERENCES connected_accounts(id) ON DELETE CASCADE",
    ),
    (
        "outgoing_posts",
        "outgoing_posts_card_id_fkey",
        "FOREIGN KEY (card_id) REFERENCES cards(id) ON DELETE CASCADE",
    ),
    (
        "outgoing_posts",
        "outgoing_posts_user_id_fkey",
        "FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE",
    ),
    (
        "settings",
        "settings_user_id_fkey",
        "FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE",
    ),
    (
        "sync_logs",
        "sync_logs_account_id_fkey",
        "FOREIGN KEY (account_id) REFERENCES connected_accounts(id) ON DELETE SET NULL",
    ),
    (
        "sync_logs",
        "sync_logs_user_id_fkey",
        "FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE",
    ),
]

COLUMNS = [
    ("users", "id"),
    ("cards", "id"),
    ("cards", "user_id"),
    ("cards", "account_id"),
    ("connected_accounts", "id"),
    ("connected_accounts", "user_id"),
    ("outgoing_posts", "id"),
    ("outgoing_posts", "user_id"),
    ("outgoing_posts", "card_id"),
    ("outgoing_posts", "account_id"),
    ("oidc_sessions", "id"),
    ("oidc_sessions", "user_id"),
    ("audit_events", "id"),
    ("audit_events", "user_id"),
    ("settings", "user_id"),
    ("sync_logs", "user_id"),
    ("sync_logs", "account_id"),
]


def _recast(target_type: str, using: str) -> None:
    for table, name, _ddl in FKS:
        op.execute(f'ALTER TABLE {table} DROP CONSTRAINT "{name}"')
    for table, column in COLUMNS:
        op.execute(
            f"ALTER TABLE {table} ALTER COLUMN {column} "
            f"TYPE {target_type} USING {column}::{using}"
        )
    for table, name, ddl in FKS:
        op.execute(f'ALTER TABLE {table} ADD CONSTRAINT "{name}" {ddl}')


def upgrade() -> None:
    """Upgrade schema."""
    _recast("uuid", "uuid")


def downgrade() -> None:
    """Downgrade schema."""
    _recast("varchar(36)", "text")
