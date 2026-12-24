"""planned_statuses: a Mattermost custom status set at a later moment

Revision ID: 6f2b8c1d9e34
Revises: 3c7d1e8a4f20
Create Date: 2026-12-24 17:00:00.000000

A new table that an older server never reads, so the release stays
rolling-safe. Hand-written: autogenerate drops every type-bound enum CHECK.
"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "6f2b8c1d9e34"
down_revision: Union[str, Sequence[str], None] = "3c7d1e8a4f20"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "planned_statuses",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("account_id", sa.Uuid(), nullable=False),
        sa.Column("emoji", sa.String(length=64), nullable=False),
        sa.Column("text", sa.LargeBinary(), nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "state",
            sa.Enum(
                "scheduled",
                "active",
                "failed",
                name="ck_planned_statuses_state",
                native_enum=False,
                create_constraint=True,
                length=16,
            ),
            nullable=False,
        ),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("failure_detail", sa.String(length=300), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("ends_at IS NULL OR ends_at > starts_at", name="ck_planned_statuses_order"),
        sa.ForeignKeyConstraint(["account_id"], ["connected_accounts.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["account_id", "user_id"],
            ["connected_accounts.id", "connected_accounts.user_id"],
            name="fk_planned_status_account_user",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_planned_statuses_due", "planned_statuses", ["state", "starts_at"])
    op.create_index(op.f("ix_planned_statuses_account_id"), "planned_statuses", ["account_id"])
    op.create_index(op.f("ix_planned_statuses_user_id"), "planned_statuses", ["user_id"])


def downgrade() -> None:
    op.drop_table("planned_statuses")
