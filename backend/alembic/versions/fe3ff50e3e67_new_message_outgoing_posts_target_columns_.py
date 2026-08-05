"""new-message outgoing posts: target columns, invariant, per-user idempotency

Revision ID: fe3ff50e3e67
Revises: d9126cb3b4d3
Create Date: 2026-07-15 09:59:21.957043

Lets an outgoing_posts row target a channel or a person instead of a card:
- adds channel_id / channel_type / channel_display_name / team_display_name and
  dm_user_id / dm_display_name (the last two only ever set on a draft);
- makes card_id nullable;
- rekeys the idempotency UNIQUE from (card_id, idempotency_key) to
  (user_id, idempotency_key) so a new-message row still dedupes (NULLs compare
  distinct, so a card_id-based key would silently let a double-submit through);
- adds the CheckConstraint invariant "a sendable row has a target and a route,
  a draft may have neither" (autogenerate does not see CHECK constraints);
- adds the ix_outgoing_user_state lookup index.

A user may keep several new-message drafts at once, so there is deliberately no
one-draft-per-user unique index.

The composite tenant FKs, the account_id backfill and the attachment-ref owner
stamping already landed in earlier revisions (d9126cb3b4d3, and the fase-2a
ref work), so they are not repeated here.

DOWNGRADE IS LOSSY: a new-message row (card_id IS NULL) cannot be expressed in
the old schema, so downgrade() DELETEs those rows before restoring card_id
NOT NULL.
"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "fe3ff50e3e67"
down_revision: Union[str, Sequence[str], None] = "d9126cb3b4d3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Only scheduled/sending rows must have a target+route; draft and the terminal
# states need not (a draft composes first, and the import path inserts an
# unroutable new-message row straight as failed - see the model comment).
_INVARIANT = (
    "state NOT IN ('scheduled', 'sending') "
    "OR card_id IS NOT NULL "
    "OR (channel_id IS NOT NULL AND account_id IS NOT NULL)"
)


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("outgoing_posts", schema=None) as batch_op:
        batch_op.add_column(sa.Column("channel_id", sa.String(length=64), nullable=True))
        batch_op.add_column(sa.Column("channel_type", sa.String(length=2), nullable=True))
        batch_op.add_column(
            sa.Column("channel_display_name", sa.String(length=255), nullable=True)
        )
        batch_op.add_column(sa.Column("team_display_name", sa.String(length=255), nullable=True))
        batch_op.add_column(sa.Column("dm_user_id", sa.String(length=64), nullable=True))
        batch_op.add_column(sa.Column("dm_display_name", sa.String(length=255), nullable=True))
        batch_op.alter_column("card_id", existing_type=sa.VARCHAR(length=36), nullable=True)
        batch_op.drop_constraint(batch_op.f("ux_outgoing_idempotency"), type_="unique")
        batch_op.create_unique_constraint(
            "ux_outgoing_idempotency", ["user_id", "idempotency_key"]
        )
        batch_op.create_check_constraint("ck_outgoing_sendable_has_route", _INVARIANT)
        batch_op.create_index("ix_outgoing_user_state", ["user_id", "state"], unique=False)


def downgrade() -> None:
    """Downgrade schema. LOSSY: drops new-message rows the old schema cannot hold."""
    # A row with card_id IS NULL has no representation once card_id is NOT NULL
    # again; delete it before the alter so the NOT NULL restore does not fail.
    op.execute("DELETE FROM outgoing_posts WHERE card_id IS NULL")
    with op.batch_alter_table("outgoing_posts", schema=None) as batch_op:
        batch_op.drop_index("ix_outgoing_user_state")
        batch_op.drop_constraint("ck_outgoing_sendable_has_route", type_="check")
        batch_op.drop_constraint("ux_outgoing_idempotency", type_="unique")
        batch_op.create_unique_constraint(
            batch_op.f("ux_outgoing_idempotency"), ["card_id", "idempotency_key"]
        )
        batch_op.alter_column("card_id", existing_type=sa.VARCHAR(length=36), nullable=False)
        batch_op.drop_column("dm_display_name")
        batch_op.drop_column("dm_user_id")
        batch_op.drop_column("team_display_name")
        batch_op.drop_column("channel_display_name")
        batch_op.drop_column("channel_type")
        batch_op.drop_column("channel_id")
