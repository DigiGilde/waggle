"""triage priority hidden

Revision ID: 7b3e9d41c2a8
Revises: 24ee5667259c
Create Date: 2026-10-25 12:00:00.000000

A third TriagePriority, `hidden`: a channel rule that keeps the channel off
both pages. Hand-written because the CHECK behind an `enum_column()` is
type-bound, which alembic filters out of its autogenerate comparison.

The downgrade turns `hidden` rules into `feed` before the narrow CHECK comes
back: that keeps the channel out of the Postvak, where deleting the rule would
put it straight back in.

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "7b3e9d41c2a8"
down_revision: Union[str, Sequence[str], None] = "24ee5667259c"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_NAME = "ck_triage_rules_priority"
_TABLE = "triage_rules"


def _condition(values: Sequence[str]) -> str:
    rendered = ", ".join(f"'{v}'" for v in values)
    return f"priority IN ({rendered})"


def upgrade() -> None:
    """Upgrade schema."""
    op.drop_constraint(_NAME, _TABLE, type_="check")
    op.create_check_constraint(_NAME, _TABLE, _condition(("top", "feed", "hidden")))


def downgrade() -> None:
    """Downgrade schema."""
    op.execute("UPDATE triage_rules SET priority = 'feed' WHERE priority = 'hidden'")
    op.drop_constraint(_NAME, _TABLE, type_="check")
    op.create_check_constraint(_NAME, _TABLE, _condition(("top", "feed")))
