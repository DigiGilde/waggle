"""multi-server: account_id on cards/outgoing, base_url column, per-server unique keys

Revision ID: 3d025601e502
Revises: dbbe69a3867d
Create Date: 2026-05-17 20:39:23.184799

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "3d025601e502"
down_revision: Union[str, Sequence[str], None] = "dbbe69a3867d"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Lightweight selectables for the data backfill (typed so JSON deserialises
# on both SQLite and Postgres).
_accounts = sa.table(
    "connected_accounts",
    sa.column("id", sa.String),
    sa.column("user_id", sa.String),
    sa.column("provider", sa.String),
    sa.column("base_url", sa.String),
    sa.column("meta", sa.JSON),
)
_cards = sa.table(
    "cards",
    sa.column("id", sa.String),
    sa.column("user_id", sa.String),
    sa.column("account_id", sa.String),
)
_outgoing = sa.table(
    "outgoing_posts",
    sa.column("id", sa.String),
    sa.column("card_id", sa.String),
    sa.column("account_id", sa.String),
)


def upgrade() -> None:
    """Upgrade schema."""
    bind = op.get_bind()

    # --- connected_accounts: promote base_url out of meta JSON --------------
    op.add_column(
        "connected_accounts",
        sa.Column("base_url", sa.String(length=512), nullable=True),
    )
    for acc_id, meta in bind.execute(
        sa.select(_accounts.c.id, _accounts.c.meta)
    ).fetchall():
        base_url = ""
        if isinstance(meta, dict):
            base_url = meta.get("base_url") or ""
        bind.execute(
            sa.update(_accounts)
            .where(_accounts.c.id == acc_id)
            .values(base_url=base_url)
        )
    with op.batch_alter_table("connected_accounts", schema=None) as batch_op:
        batch_op.alter_column("base_url", existing_type=sa.String(length=512), nullable=False)
        batch_op.drop_constraint("ux_accounts_provider_user", type_="unique")
        batch_op.create_unique_constraint(
            "ux_accounts_provider_base_url_user", ["provider", "base_url", "user_id"]
        )

    # --- cards.account_id: backfill from the user's single MM account -------
    op.add_column("cards", sa.Column("account_id", sa.String(length=36), nullable=True))
    user_to_account = {
        user_id: acc_id
        for acc_id, user_id in bind.execute(
            sa.select(_accounts.c.id, _accounts.c.user_id).where(
                _accounts.c.provider == "mattermost"
            )
        ).fetchall()
    }
    for user_id, acc_id in user_to_account.items():
        bind.execute(
            sa.update(_cards)
            .where(_cards.c.user_id == user_id)
            .values(account_id=acc_id)
        )
    with op.batch_alter_table("cards", schema=None) as batch_op:
        batch_op.drop_constraint("ux_cards_source_user", type_="unique")
        batch_op.create_index(batch_op.f("ix_cards_account_id"), ["account_id"], unique=False)
        batch_op.create_foreign_key(
            "fk_cards_account_id",
            "connected_accounts",
            ["account_id"],
            ["id"],
            ondelete="CASCADE",
        )
        batch_op.create_unique_constraint(
            "ux_cards_source_account", ["source", "account_id", "source_id"]
        )

    # --- outgoing_posts.account_id: backfill from the parent card ----------
    op.add_column(
        "outgoing_posts", sa.Column("account_id", sa.String(length=36), nullable=True)
    )
    card_to_account = {
        card_id: acc_id
        for card_id, acc_id in bind.execute(
            sa.select(_cards.c.id, _cards.c.account_id)
        ).fetchall()
    }
    for card_id, acc_id in card_to_account.items():
        if acc_id is None:
            continue
        bind.execute(
            sa.update(_outgoing)
            .where(_outgoing.c.card_id == card_id)
            .values(account_id=acc_id)
        )
    with op.batch_alter_table("outgoing_posts", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_outgoing_posts_account_id"), ["account_id"], unique=False
        )
        batch_op.create_foreign_key(
            "fk_outgoing_posts_account_id",
            "connected_accounts",
            ["account_id"],
            ["id"],
            ondelete="CASCADE",
        )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("outgoing_posts", schema=None) as batch_op:
        batch_op.drop_constraint("fk_outgoing_posts_account_id", type_="foreignkey")
        batch_op.drop_index(batch_op.f("ix_outgoing_posts_account_id"))
    op.drop_column("outgoing_posts", "account_id")

    with op.batch_alter_table("cards", schema=None) as batch_op:
        batch_op.drop_constraint("ux_cards_source_account", type_="unique")
        batch_op.drop_constraint("fk_cards_account_id", type_="foreignkey")
        batch_op.drop_index(batch_op.f("ix_cards_account_id"))
        batch_op.create_unique_constraint(
            "ux_cards_source_user", ["source", "source_id", "user_id"]
        )
    op.drop_column("cards", "account_id")

    with op.batch_alter_table("connected_accounts", schema=None) as batch_op:
        batch_op.drop_constraint("ux_accounts_provider_base_url_user", type_="unique")
        batch_op.create_unique_constraint(
            "ux_accounts_provider_user", ["provider", "user_id"]
        )
    op.drop_column("connected_accounts", "base_url")
