"""mark onboarding hints seen for users who already connected a server

Revision ID: c1f0a7d92b41
Revises: 8bb02837008c
Create Date: 2026-07-12

Anyone who already connected a Mattermost server has been through onboarding the
hard way. Without this they would all get the coach-marks on the first deploy.

Only rows with an empty hints_seen are touched, so re-running is a no-op and a
user who deliberately reset their hints keeps them.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c1f0a7d92b41"
down_revision: str | Sequence[str] | None = "8bb02837008c"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SEEN = ["hint.token.v1", "hint.inbox-tour.v1"]

# Typed selectables: a raw-SQL string comparison on hints_seen breaks on
# Postgres (the json type has no = operator and no implicit varchar cast);
# typed constructs render the right casts on both dialects.
_settings = sa.table(
    "settings",
    sa.column("user_id", sa.String),
    sa.column("hints_seen", sa.JSON),
)
_accounts = sa.table("connected_accounts", sa.column("user_id", sa.String))

_hints_text = sa.cast(_settings.c.hints_seen, sa.Text)


def upgrade() -> None:
    op.execute(
        _settings.update()
        .where(sa.or_(_settings.c.hints_seen.is_(None), _hints_text == "[]"))
        .where(_settings.c.user_id.in_(sa.select(_accounts.c.user_id)))
        .values(hints_seen=SEEN)
    )


def downgrade() -> None:
    import json

    op.execute(
        _settings.update()
        .where(_hints_text == json.dumps(SEEN))
        .values(hints_seen=[])
    )
