"""enum check constraints

Revision ID: bbb61972ff62
Revises: 555e7b0d2c46
Create Date: 2026-08-08 00:29:13.541755

Every closed value list in the models is a CHECK constraint here. The ten that
back an `enum_column()` are type-bound CheckConstraints in SQLAlchemy, and
alembic filters those out of its autogenerate comparison, so they can only be
written by hand: `--autogenerate` produced an empty revision. The two retention
constraints are hand-written in the model as well and are visible to
autogenerate, which is why they must land in the same revision as the model
change.

Constraints only. No column type changes, no data migration.

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "bbb61972ff62"
down_revision: Union[str, Sequence[str], None] = "555e7b0d2c46"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _in(column: str, values: Sequence[str]) -> str:
    rendered = ", ".join(f"'{v}'" for v in values)
    return f"{column} IN ({rendered})"


# (constraint name, table, condition), in the order the upgrade adds them.
CONSTRAINTS: tuple[tuple[str, str, str], ...] = (
    ("ck_cards_track", "cards", _in("track", ("inbox", "reading_list"))),
    (
        "ck_cards_cleanup_status",
        "cards",
        _in(
            "cleanup_status",
            ("not_applicable", "pending", "running", "succeeded", "failed"),
        ),
    ),
    (
        "ck_outgoing_posts_state",
        "outgoing_posts",
        _in("state", ("draft", "scheduled", "sending", "sent", "cancelled", "failed")),
    ),
    (
        "ck_outgoing_posts_cancellation_reason",
        "outgoing_posts",
        _in(
            "cancellation_reason",
            (
                "cancelled_by_user",
                "thread_changed",
                "token_expired",
                "mm_failure",
                "schedule_expired_during_import",
            ),
        ),
    ),
    (
        "ck_outgoing_posts_channel_type",
        "outgoing_posts",
        _in("channel_type", ("O", "P", "D", "G")),
    ),
    (
        "ck_connected_accounts_status",
        "connected_accounts",
        _in("status", ("ok", "expired", "error")),
    ),
    (
        "ck_sync_logs_job_type",
        "sync_logs",
        _in("job_type", ("sync_poll", "unsave_retry", "manual_trigger")),
    ),
    ("ck_sync_logs_status", "sync_logs", _in("status", ("success", "error"))),
    ("ck_settings_theme", "settings", _in("theme", ("system", "light", "dark"))),
    (
        "ck_audit_events_event_type",
        "audit_events",
        _in(
            "event_type",
            (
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
            ),
        ),
    ),
    (
        "ck_settings_retention_finished_posts_days",
        "settings",
        "retention_finished_posts_days IN (30, 90, 180, 365)",
    ),
    (
        "ck_settings_retention_completed_cards_days",
        "settings",
        "retention_completed_cards_days IN (30, 90, 180, 365)",
    ),
)


def upgrade() -> None:
    """Upgrade schema."""
    for name, table, condition in CONSTRAINTS:
        op.create_check_constraint(name, table, condition)


def downgrade() -> None:
    """Downgrade schema."""
    for name, table, _condition in reversed(CONSTRAINTS):
        op.drop_constraint(name, table, type_="check")
