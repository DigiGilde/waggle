"""composite tenant fks on outgoing_posts

Revision ID: d9126cb3b4d3
Revises: 3d025601e502
Create Date: 2026-07-12 14:23:39.822135

Makes the owner of an outgoing post a database guarantee instead of an application
convention: a row's card belongs to the row's owner, and so does the account whose
token sends it.

The single-column FKs on card_id and account_id stay. They are subsumed by the
composite ones, but the card_id FK was created unnamed in dbbe69a3867d, and an
unnamed constraint cannot be dropped in a batch_alter_table on SQLite without
rebuilding the table from a hand-written copy_from. This migration runs at
application startup (sync_runner._ensure_schema); a table rebuild is not worth the
redundancy it would save.

"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d9126cb3b4d3"
down_revision: Union[str, Sequence[str], None] = "3d025601e502"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# Lightweight selectables for the data backfill.
_cards = sa.table(
    "cards",
    sa.column("id", sa.String),
    sa.column("user_id", sa.String),
    sa.column("account_id", sa.String),
)
_accounts = sa.table(
    "connected_accounts",
    sa.column("id", sa.String),
    sa.column("user_id", sa.String),
)
_outgoing = sa.table(
    "outgoing_posts",
    sa.column("id", sa.String),
    sa.column("user_id", sa.String),
    sa.column("card_id", sa.String),
    sa.column("account_id", sa.String),
)


def upgrade() -> None:
    """Upgrade schema."""
    bind = op.get_bind()

    card_owner: dict[str, str] = {}
    card_account: dict[str, str | None] = {}
    for card_id, owner, acc_id in bind.execute(
        sa.select(_cards.c.id, _cards.c.user_id, _cards.c.account_id)
    ).fetchall():
        card_owner[card_id] = owner
        card_account[card_id] = acc_id

    account_owner = {
        acc_id: owner
        for acc_id, owner in bind.execute(
            sa.select(_accounts.c.id, _accounts.c.user_id)
        ).fetchall()
    }

    for op_id, row_owner, card_id, acc_id in bind.execute(
        sa.select(
            _outgoing.c.id,
            _outgoing.c.user_id,
            _outgoing.c.card_id,
            _outgoing.c.account_id,
        )
    ).fetchall():
        values: dict[str, str | None] = {}

        # The runner has always sent with the CARD owner's token, so aligning the
        # row's owner with the card's changes no behaviour - it only makes the
        # invariant the code already relies on true in the data. Expected: zero rows.
        owner = card_owner.get(card_id)
        if owner is not None and owner != row_owner:
            values["user_id"] = owner
            row_owner = owner

        # account_id is nullable only because 3d025601e502 backfilled legacy rows.
        # After this the runner reads it off the row and never falls back to the card.
        effective = acc_id if acc_id is not None else card_account.get(card_id)
        # An account that is not the row owner's cannot satisfy the new FK. Null it
        # rather than block the upgrade: the row then lands in "Verzendproblemen" with
        # "geen Mattermost-account gekoppeld" - visible - instead of silently departing
        # with the wrong token. This migration runs at startup, so a hard failure here
        # is a pod that will not boot.
        if effective is not None and account_owner.get(effective) != row_owner:
            effective = None
        if effective != acc_id:
            values["account_id"] = effective

        if values:
            bind.execute(sa.update(_outgoing).where(_outgoing.c.id == op_id).values(**values))

    # FK targets. `id` is already the PK on both tables, so these add no restriction;
    # they exist only so a composite FK can reference them.
    with op.batch_alter_table("cards", schema=None) as batch_op:
        batch_op.create_unique_constraint("ux_cards_id_user", ["id", "user_id"])
    with op.batch_alter_table("connected_accounts", schema=None) as batch_op:
        batch_op.create_unique_constraint("ux_accounts_id_user", ["id", "user_id"])

    with op.batch_alter_table("outgoing_posts", schema=None) as batch_op:
        batch_op.create_foreign_key(
            "fk_outgoing_card_user",
            "cards",
            ["card_id", "user_id"],
            ["id", "user_id"],
            ondelete="CASCADE",
        )
        batch_op.create_foreign_key(
            "fk_outgoing_account_user",
            "connected_accounts",
            ["account_id", "user_id"],
            ["id", "user_id"],
            ondelete="CASCADE",
        )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("outgoing_posts", schema=None) as batch_op:
        batch_op.drop_constraint("fk_outgoing_account_user", type_="foreignkey")
        batch_op.drop_constraint("fk_outgoing_card_user", type_="foreignkey")
    with op.batch_alter_table("connected_accounts", schema=None) as batch_op:
        batch_op.drop_constraint("ux_accounts_id_user", type_="unique")
    with op.batch_alter_table("cards", schema=None) as batch_op:
        batch_op.drop_constraint("ux_cards_id_user", type_="unique")
