"""audit security event types

Revision ID: a1c4f07b52de
Revises: 1c7629f99039
Create Date: 2026-09-19 10:00:00.000000

Three members join AuditEventType: login_failed, backchannel_logout and
admin_key_rotation. Hand-written because the CHECK behind an `enum_column()`
is type-bound, which alembic filters out of its autogenerate comparison.

The downgrade deletes the rows carrying the new values first: the narrow
CHECK cannot be created while they exist. The pod log keeps the same events.

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a1c4f07b52de"
down_revision: Union[str, Sequence[str], None] = "1c7629f99039"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_NAME = "ck_audit_events_event_type"
_TABLE = "audit_events"

_OLD_VALUES: tuple[str, ...] = (
    "data_export",
    "data_import_replace",
    "data_import_merge",
    "account_login",
    "account_logout",
    "account_deleted",
    "terms_accepted",
    "mm_token_connected",
    "mm_token_removed",
    "outgoing_attachment_sent",
    "outgoing_attachment_quota",
    "retention_purged",
)

_ADDED_VALUES: tuple[str, ...] = (
    "login_failed",
    "backchannel_logout",
    "admin_key_rotation",
)


def _condition(values: Sequence[str]) -> str:
    rendered = ", ".join(f"'{v}'" for v in values)
    return f"event_type IN ({rendered})"


def upgrade() -> None:
    """Upgrade schema."""
    op.drop_constraint(_NAME, _TABLE, type_="check")
    op.create_check_constraint(_NAME, _TABLE, _condition(_OLD_VALUES + _ADDED_VALUES))


def downgrade() -> None:
    """Downgrade schema."""
    rendered = ", ".join(f"'{v}'" for v in _ADDED_VALUES)
    op.execute(f"DELETE FROM audit_events WHERE event_type IN ({rendered})")  # noqa: S608
    op.drop_constraint(_NAME, _TABLE, type_="check")
    op.create_check_constraint(_NAME, _TABLE, _condition(_OLD_VALUES))
