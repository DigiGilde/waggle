"""outgoing post destination

Revision ID: 1c7629f99039
Revises: 98aee9976b23
Create Date: 2026-08-13

Additive. Existing rows become 'thread', which is the behaviour they already
had. Both CHECKs are written by hand: the enum one is type-bound and alembic
filters those out of autogenerate, and the route one has to land in the same
revision as its model declaration.

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "1c7629f99039"
down_revision: Union[str, Sequence[str], None] = "e2d10f6723fd"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        "outgoing_posts",
        sa.Column(
            "destination",
            sa.String(length=8),
            nullable=False,
            server_default="thread",
        ),
    )
    op.create_check_constraint(
        "ck_outgoing_posts_destination",
        "outgoing_posts",
        "destination IN ('thread', 'channel')",
    )
    op.create_check_constraint(
        "ck_outgoing_route_is_card_or_channel",
        "outgoing_posts",
        "NOT (card_id IS NOT NULL AND channel_id IS NOT NULL)",
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_constraint("ck_outgoing_route_is_card_or_channel", "outgoing_posts", type_="check")
    op.drop_constraint("ck_outgoing_posts_destination", "outgoing_posts", type_="check")
    op.drop_column("outgoing_posts", "destination")
