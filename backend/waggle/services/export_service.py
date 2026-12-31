"""Export-side service: cards + settings + outgoing_posts + triage rules.

Deliberately excludes runtime-only state (cleanup_*, thread_root_id),
auth-bound data (connected_accounts), planned statuses (they belong to a
connected account), and re-generatable state (sync_logs, audit_events). What
stays is what the user authored or marked: card
status, position, notes, source_data, timestamps, and draft/scheduled posts.

OutgoingPost rows with state="sending" are skipped: they are in-progress
transient state and re-creating them on a different instance is meaningless.
Physical file attachments (WAGGLE_DATA_DIR/outgoing-files/) are excluded to
keep the bundle size manageable; only the post metadata is exported.
"""

import uuid
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Card, OutgoingPost, TriageRule
from ..models.outgoing_post import OutgoingState
from ..schemas.portable_data import (
    BundleData,
    CardRecord,
    OutgoingPostRecord,
    PlainBundle,
    SettingsRecord,
    TriageRuleRecord,
)
from . import settings_service


async def build_export_bundle(session: AsyncSession, user_id: uuid.UUID) -> PlainBundle:
    cards = (
        (
            await session.execute(
                select(Card).where(Card.user_id == user_id).order_by(Card.created_at)
            )
        )
        .scalars()
        .all()
    )

    card_records = [
        CardRecord.model_validate(
            {
                "id": c.id,
                "source": c.source,
                "source_id": c.source_id,
                "track": c.track,
                "position": c.position,
                "started_at": c.started_at,
                "completed_at": c.completed_at,
                "bubble_up_at": c.bubble_up_at,
                "viewed_at": c.viewed_at,
                "source_data": c.source_data or {},
                "notes": c.notes or "",
                "created_at": c.created_at,
                "updated_at": c.updated_at,
            }
        )
        for c in cards
    ]

    # Outgoing posts: skip "sending" (in-progress transient state).
    outgoing_rows = (
        (
            await session.execute(
                select(OutgoingPost)
                .where(OutgoingPost.user_id == user_id, OutgoingPost.state != OutgoingState.SENDING)
                .order_by(OutgoingPost.created_at)
            )
        )
        .scalars()
        .all()
    )

    outgoing_records = [
        OutgoingPostRecord.model_validate(
            {
                "id": p.id,
                "card_id": p.card_id,
                "destination": p.destination,
                "root_id": p.root_id,
                "channel_id": p.channel_id,
                "channel_type": p.channel_type,
                "channel_display_name": p.channel_display_name,
                "team_display_name": p.team_display_name,
                "dm_user_id": p.dm_user_id,
                "dm_display_name": p.dm_display_name,
                "state": p.state,
                "content": p.content or "",
                "scheduled_at": p.scheduled_at,
                "sequence": p.sequence,
                "abort_on_thread_change": p.abort_on_thread_change,
                "mark_card_done_on_send": p.mark_card_done_on_send,
                "created_at": p.created_at,
                "updated_at": p.updated_at,
            }
        )
        for p in outgoing_rows
    ]

    # Triage overrides: user-authored preference, so they travel. account_id
    # does not - see TriageRuleRecord.
    triage_rows = (
        (
            await session.execute(
                select(TriageRule)
                .where(TriageRule.user_id == user_id)
                .order_by(TriageRule.created_at, TriageRule.id)
            )
        )
        .scalars()
        .all()
    )
    triage_records = [
        TriageRuleRecord(
            scope=r.scope,
            scope_id=r.scope_id,
            priority=r.priority,
        )
        for r in triage_rows
    ]

    settings_row = await settings_service.get_settings_row(session, user_id)

    settings_record = SettingsRecord(
        sync_interval_seconds=settings_row.sync_interval_seconds,
        theme=settings_row.theme,
        open_links_in_desktop_app=settings_row.open_links_in_desktop_app,
        shortcuts_enabled=settings_row.shortcuts_enabled,
        group_unread_by_team=settings_row.group_unread_by_team,
        spellcheck_enabled=settings_row.spellcheck_enabled,
    )

    return PlainBundle(
        format_version=1,
        exported_at=datetime.now(UTC),
        data=BundleData(
            cards=card_records,
            settings=settings_record,
            outgoing_posts=outgoing_records,
            triage_rules=triage_records,
        ),
    )
