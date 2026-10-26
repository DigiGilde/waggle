"""Import service: phase 1 (validate + decrypt + diff) and phase 2 (atomic write).

Phase 1 (compute_diff): pure read-side. Validates bundle structure,
decrypts if needed, and computes counts and settings-diff for the
preview. Used by both dry-run and real-run paths.

Phase 2 (apply_writes): wrapped in a single async with session.begin()
so a failure rolls back both the data changes and the audit-event.
"""

import uuid
from datetime import UTC, datetime
from typing import Literal

from cryptography.exceptions import InvalidTag
from pydantic import ValidationError
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..api import problems
from ..models import Card, ConnectedAccount, OutgoingPost, TriageRule
from ..models.account import AccountProvider
from ..models.audit_event import AuditEventType
from ..models.outgoing_post import (
    CancellationReason,
    ChannelType,
    OutgoingDestination,
    OutgoingState,
)
from ..models.settings import Theme
from ..schemas.card import CardSourceData
from ..schemas.portable_data import (
    Bundle,
    CardCounts,
    ImportRequest,
    ImportResponse,
    OutgoingStateCounts,
    PlainBundle,
    ReplacedCounts,
    SettingsDiffEntry,
    SettingsRecord,
)
from . import audit_service, settings_service
from .crypto_bundle import decrypt_bundle_payload

SUPPORTED_FORMAT_VERSIONS = [1]


def _validation_detail(exc: ValidationError) -> str:
    # Field paths only: str(exc) would append "input_value=..." per error,
    # reflecting bundle content (card text, notes) back in the response.
    locs = sorted({".".join(str(p) for p in err["loc"]) for err in exc.errors(include_input=False)})
    if len(locs) > 5:
        locs = [*locs[:5], "..."]
    return f"Ongeldige velden: {', '.join(locs)}"


def parse_import_request(raw_body: bytes) -> ImportRequest:
    """Parse and validate the incoming JSON body. Raises Problem on error."""
    try:
        return ImportRequest.model_validate_json(raw_body)
    except ValidationError as exc:
        # Look for unsupported format_version specifically so we can return
        # a more specific Problem type.
        for err in exc.errors():
            loc = err.get("loc", ())
            if "format_version" in loc and err.get("type") == "literal_error":
                input_value = err.get("input")
                if isinstance(input_value, int):
                    raise problems.unsupported_format_version(
                        received=input_value,
                        supported=SUPPORTED_FORMAT_VERSIONS,
                    ) from exc
        raise problems.validation_error(detail=_validation_detail(exc)) from exc


def decrypt_bundle(bundle: Bundle, *, recovery_key: str | None) -> PlainBundle:
    """Return a PlainBundle. If the input is encrypted, decrypt with the key.

    Raises Problem on missing key, wrong key, or decrypted-payload-invalid.
    """
    if isinstance(bundle, PlainBundle):
        return bundle

    if recovery_key is None or not recovery_key.strip():
        raise problems.recovery_key_required()

    sanitized_key = "".join(recovery_key.split())

    try:
        plain_bytes = decrypt_bundle_payload(bundle.ciphertext, bundle.nonce, sanitized_key)
    except (InvalidTag, ValueError) as exc:
        raise problems.decryption_failed() from exc

    try:
        return PlainBundle.model_validate_json(plain_bytes)
    except ValidationError as exc:
        raise problems.decrypted_payload_invalid(detail=_validation_detail(exc)) from exc


async def compute_diff(
    session: AsyncSession,
    bundle: PlainBundle,
    *,
    user_id: uuid.UUID,
    mode: Literal["merge", "replace"],
    apply_settings: list[str],
) -> ImportResponse:
    """Phase 1: read-side. No DB writes.

    Returns an ImportResponse-shaped object with counts and settings_diff.
    Identical between dry-run and real-run.
    """
    bundle_source_ids = {c.source_id for c in bundle.data.cards}

    now = datetime.now(UTC)

    if mode == "replace":
        existing_cards = (
            (await session.execute(select(Card).where(Card.user_id == user_id))).scalars().all()
        )
        replaced_cards_count = len(existing_cards)
        replaced_notes_count = sum(1 for c in existing_cards if c.notes)
        # In replace mode every card in the bundle is added (skipped_existing=0).
        added_cards = len(bundle.data.cards)
        skipped_cards = 0

        existing_drafts_count = len(
            (
                await session.execute(
                    select(OutgoingPost).where(
                        OutgoingPost.user_id == user_id,
                        OutgoingPost.state == OutgoingState.DRAFT,
                    )
                )
            )
            .scalars()
            .all()
        )
        existing_scheduled_count = len(
            (
                await session.execute(
                    select(OutgoingPost).where(
                        OutgoingPost.user_id == user_id,
                        OutgoingPost.state == OutgoingState.SCHEDULED,
                    )
                )
            )
            .scalars()
            .all()
        )
        replaced = ReplacedCounts(
            cards=replaced_cards_count,
            drafts=existing_drafts_count,
            scheduled=existing_scheduled_count,
            notes=replaced_notes_count,
            settings=1,  # always 1 settings row
        )

        # All bundle posts added in replace mode (no dedup check needed), except a
        # new-message non-draft record with no channel, which _insert drops as
        # unroutable - keep the "added" count in step with what actually lands.
        # A new-message draft may lack a channel (DM target or no target yet).
        def _targetless(p) -> bool:
            return p.card_id is None and p.channel_id is None and p.state != OutgoingState.DRAFT

        bundle_drafts = [
            p
            for p in bundle.data.outgoing_posts
            if p.state == OutgoingState.DRAFT and not _targetless(p)
        ]
        bundle_scheduled = [
            p
            for p in bundle.data.outgoing_posts
            if p.state == OutgoingState.SCHEDULED and not _targetless(p)
        ]
        added_drafts = len(bundle_drafts)
        skipped_drafts = 0
        added_scheduled = len(bundle_scheduled)
        skipped_scheduled = 0
    else:  # merge
        # Build source_id -> db_card_id map for cards that already exist in this user's DB.
        existing_source_to_id = {
            row[0]: row[1]
            for row in (
                await session.execute(
                    select(Card.source_id, Card.id).where(
                        Card.user_id == user_id,
                        Card.source_id.in_(bundle_source_ids),
                    )
                )
            ).all()
        }
        existing_source_ids = set(existing_source_to_id.keys())
        skipped_cards = len(existing_source_ids)
        added_cards = len(bundle.data.cards) - skipped_cards
        replaced = None

        # For merge: dedup outgoing-posts on content-shaped keys, mirroring
        # _insert_outgoing_posts. Only cards that map to an existing db-card can
        # produce post-conflicts; posts attaching to newly-inserted cards have no
        # existing rows to collide with.
        bundle_to_existing_db_id = {
            c.id: existing_source_to_id[c.source_id]
            for c in bundle.data.cards
            if c.source_id in existing_source_to_id
        }

        existing_card_keys = await _existing_card_keys(session, user_id)
        existing_new_message = await _existing_new_message_keys(session, user_id)
        cards_with_draft = await _cards_with_draft(session, user_id)

        def _post_will_skip(p) -> bool:
            if p.card_id is None:
                # A new-message non-draft record with no channel is unroutable:
                # _insert drops it, so it must not count as "added" here either
                # (spec: keep the preview count and the insert in step). A draft
                # may lack a channel. Otherwise dedup on the new-message key.
                if p.channel_id is None and p.state != OutgoingState.DRAFT:
                    return True
                return _new_message_key(p) in existing_new_message
            if p.card_id not in bundle_to_existing_db_id:
                return False  # post attaches to a fresh card; no conflict possible
            db_card_id = bundle_to_existing_db_id[p.card_id]
            # One draft per card (ux_outgoing_one_draft_per_card): the existing
            # draft wins, like merge keeps existing card data.
            if p.state == OutgoingState.DRAFT and db_card_id in cards_with_draft:
                return True
            return (db_card_id, _norm_dt(p.scheduled_at), p.content) in existing_card_keys

        bundle_drafts = [p for p in bundle.data.outgoing_posts if p.state == OutgoingState.DRAFT]
        bundle_scheduled = [
            p for p in bundle.data.outgoing_posts if p.state == OutgoingState.SCHEDULED
        ]
        skipped_drafts = sum(1 for p in bundle_drafts if _post_will_skip(p))
        added_drafts = len(bundle_drafts) - skipped_drafts
        skipped_scheduled = sum(1 for p in bundle_scheduled if _post_will_skip(p))
        added_scheduled = len(bundle_scheduled) - skipped_scheduled

    # Calculate how many scheduled posts would be expired at import time.
    schedule_expired = sum(
        1 for p in bundle_scheduled if p.scheduled_at is not None and p.scheduled_at < now
    )

    # Count bundle cards with notes. For merge: only cards that will actually be added
    # (not skipped). For replace: all bundle cards.
    if mode == "replace":
        bundle_notes_count = sum(1 for c in bundle.data.cards if c.notes)
    else:
        bundle_notes_count = sum(
            1 for c in bundle.data.cards if c.notes and c.source_id not in existing_source_ids
        )

    # Settings diff: compare current user's row to bundle.
    current_settings = await settings_service.get_settings_row(session, user_id)
    bundle_settings = bundle.data.settings

    settings_diff: list[SettingsDiffEntry] = []
    pairs = [
        (
            "sync_interval_seconds",
            current_settings.sync_interval_seconds,
            bundle_settings.sync_interval_seconds,
        ),
        ("theme", current_settings.theme, bundle_settings.theme),
        (
            "open_links_in_desktop_app",
            current_settings.open_links_in_desktop_app,
            bundle_settings.open_links_in_desktop_app,
        ),
        (
            "shortcuts_enabled",
            current_settings.shortcuts_enabled,
            bundle_settings.shortcuts_enabled,
        ),
        (
            "group_unread_by_team",
            current_settings.group_unread_by_team,
            bundle_settings.group_unread_by_team,
        ),
        (
            "spellcheck_enabled",
            current_settings.spellcheck_enabled,
            bundle_settings.spellcheck_enabled,
        ),
    ]
    for key, current, in_bundle in pairs:
        if current != in_bundle:
            settings_diff.append(SettingsDiffEntry(key=key, current=current, in_bundle=in_bundle))

    return ImportResponse(
        dry_run=True,  # caller flips this for real-run
        mode=mode,
        cards=CardCounts(added=added_cards, skipped_existing=skipped_cards),
        drafts=OutgoingStateCounts(
            added=added_drafts,
            skipped_existing=skipped_drafts,
            schedule_expired=0,
        ),
        scheduled=OutgoingStateCounts(
            added=added_scheduled,
            skipped_existing=skipped_scheduled,
            schedule_expired=schedule_expired,
        ),
        notes=bundle_notes_count,
        settings_diff=settings_diff,
        settings_applied=list(apply_settings),
        replaced_existing=replaced,
    )


async def perform_import(
    session: AsyncSession,
    raw_body: bytes,
    *,
    user_id: uuid.UUID,
    dry_run: bool,
) -> ImportResponse:
    """Two-phase import.

    Phase 1 (validation + decrypt + diff) runs outside the transaction.
    Phase 2 (writes + audit) runs inside async with session.begin().
    Failure in phase 2 rolls back both the data changes and the audit event.
    """
    request = parse_import_request(raw_body)
    plain_bundle = decrypt_bundle(request.bundle, recovery_key=request.recovery_key)

    diff = await compute_diff(
        session,
        plain_bundle,
        user_id=user_id,
        mode=request.mode,
        apply_settings=request.apply_settings,
    )

    if dry_run:
        diff.dry_run = True
        return diff

    diff.dry_run = False

    # compute_diff above ran SELECTs that auto-began an implicit transaction
    # on the request-scoped session. Commit it so we can wrap the writes in
    # a fresh `session.begin()` that auto-commits on success. Without this
    # the writes would land in a SAVEPOINT inside the implicit transaction,
    # which is then rolled back when get_session() closes the session
    # without committing. AsyncSession.commit() is a no-op when there is no
    # active transaction, so this is safe even on the cold path.
    await session.commit()

    async with session.begin():
        if request.mode == "replace":
            # Delete outgoing_posts BEFORE cards to be explicit about ordering,
            # even though ON DELETE CASCADE would handle it via the FK.
            await session.execute(delete(OutgoingPost).where(OutgoingPost.user_id == user_id))
            await session.execute(delete(Card).where(Card.user_id == user_id))
            await session.execute(delete(TriageRule).where(TriageRule.user_id == user_id))
            await _apply_replace_settings(session, user_id, plain_bundle.data.settings)
        card_id_map = await _insert_new_cards(session, user_id, plain_bundle, mode=request.mode)
        await _insert_outgoing_posts(
            session, user_id, plain_bundle, mode=request.mode, card_id_map=card_id_map
        )
        await _insert_triage_rules(session, user_id, plain_bundle)
        await _expire_overdue_scheduled_posts(session, user_id)
        if request.apply_settings:
            await _apply_settings_partial(
                session, user_id, plain_bundle.data.settings, request.apply_settings
            )
        await audit_service.emit_event(
            session,
            AuditEventType(f"data_import_{request.mode}"),
            _audit_detail(diff, request.mode),
            user_id=user_id,
        )

    return diff


async def _insert_new_cards(
    session: AsyncSession,
    user_id: uuid.UUID,
    bundle: PlainBundle,
    *,
    mode: Literal["merge", "replace"],
) -> dict[uuid.UUID, uuid.UUID]:
    """Insert cards from the bundle and return {bundle_card_id -> db_card_id}.

    A fresh UUID is generated for every newly-inserted card. We never reuse
    the bundle's UUIDs because the same bundle may be imported by multiple
    users on the same instance and Card.id has a global UNIQUE constraint -
    reusing IDs would collide. Callers use the returned map to translate
    foreign-key references in outgoing_posts.

    For merge-mode, cards whose (source, source_id) already exist on this
    user are skipped, and the map points the bundle-id at the EXISTING
    db-card-id so outgoing_posts referring to that card still attach to the
    right row.
    """
    from .. import models  # noqa: F401 - keep models package warm

    card_id_map: dict[uuid.UUID, uuid.UUID] = {}

    # Bundles intentionally exclude connected_accounts (auth-bound), so an
    # imported card carries no server identity. If the user has exactly one
    # Mattermost server connected, attach imports to it so the common
    # single-server export/import round-trip keeps working. With zero or
    # multiple servers we cannot disambiguate -> leave account_id NULL.
    from ..models import ConnectedAccount

    mm_accounts = (
        (
            await session.execute(
                select(ConnectedAccount.id).where(
                    ConnectedAccount.user_id == user_id,
                    ConnectedAccount.provider == AccountProvider.MATTERMOST,
                )
            )
        )
        .scalars()
        .all()
    )
    default_account_id = mm_accounts[0] if len(mm_accounts) == 1 else None

    existing_source_to_id: dict[str, uuid.UUID] = {}
    if mode == "merge":
        rows = (
            await session.execute(
                select(Card.id, Card.source_id).where(
                    Card.user_id == user_id,
                    Card.source_id.in_({c.source_id for c in bundle.data.cards}),
                )
            )
        ).all()
        existing_source_to_id = {source_id: card_id for card_id, source_id in rows}

    for record in bundle.data.cards:
        if record.source_id in existing_source_to_id:
            card_id_map[record.id] = existing_source_to_id[record.source_id]
            continue
        new_id = uuid.uuid4()
        card_id_map[record.id] = new_id
        session.add(
            Card(
                id=new_id,
                user_id=user_id,
                account_id=default_account_id,
                source=record.source,
                source_id=record.source_id,
                track=record.track,
                position=record.position,
                started_at=record.started_at,
                completed_at=record.completed_at,
                bubble_up_at=record.bubble_up_at,
                viewed_at=record.viewed_at,
                # The schema's own fields only: a bundle from before the
                # content was stripped parses through extra="allow", and a
                # plain model_dump() would write its message back in.
                source_data=record.source_data.model_dump(include=set(CardSourceData.model_fields)),
                notes=record.notes,
                created_at=record.created_at,
                updated_at=record.updated_at,
            )
        )
    return card_id_map


async def _insert_triage_rules(
    session: AsyncSession, user_id: uuid.UUID, bundle: PlainBundle
) -> None:
    """Attach the bundle's Postvak overrides to the user's Mattermost server.

    Dropped rather than guessed when zero or several servers are connected: a
    26-character channel id names a different channel on each one, so the same
    rule would move an unrelated channel. Existing rules win, like merge keeps
    existing card data, which also keeps the unique constraint out of it.
    """
    account_id = await _single_mm_account_id(session, user_id)
    if account_id is None:
        return
    existing = {
        (scope, scope_id)
        for scope, scope_id in (
            await session.execute(
                select(TriageRule.scope, TriageRule.scope_id).where(
                    TriageRule.user_id == user_id, TriageRule.account_id == account_id
                )
            )
        ).all()
    }
    for record in bundle.data.triage_rules:
        if (record.scope, record.scope_id) in existing:
            continue
        existing.add((record.scope, record.scope_id))
        session.add(
            TriageRule(
                user_id=user_id,
                account_id=account_id,
                scope=record.scope,
                scope_id=record.scope_id,
                priority=record.priority,
            )
        )


def _norm_dt(dt: datetime | None) -> str | None:
    """Canonical UTC-ISO form so a DB-read value and a JSON-parsed value compare
    equal in the dedup key even when the bundle carried a non-UTC offset."""
    if dt is None:
        return None
    return dt.astimezone(UTC).isoformat()


def _new_message_key(record) -> tuple[str | None, str | None, str | None, str | None, str]:
    """Merge-dedup key for a card-less row: target identity (with the thread, so
    a Postvak reply is not taken for a new message) + schedule + content."""
    return (
        record.channel_id,
        record.dm_user_id,
        record.root_id,
        _norm_dt(record.scheduled_at),
        record.content,
    )


async def _single_mm_account_id(session: AsyncSession, user_id: uuid.UUID) -> uuid.UUID | None:
    """The user's one connected Mattermost account, or None if zero or several.

    Mirrors _insert_new_cards' rule: a new-message row has no parent card to take a
    route from, so with exactly one server we route through it and otherwise cannot
    disambiguate.
    """
    ids = (
        (
            await session.execute(
                select(ConnectedAccount.id).where(
                    ConnectedAccount.user_id == user_id,
                    ConnectedAccount.provider == AccountProvider.MATTERMOST,
                )
            )
        )
        .scalars()
        .all()
    )
    return ids[0] if len(ids) == 1 else None


async def _existing_new_message_keys(
    session: AsyncSession, user_id: uuid.UUID
) -> set[tuple[str | None, str | None, str | None, str | None, str]]:
    """(channel_id, dm_user_id, root_id, scheduled_at, content) of the user's
    card-less rows."""
    rows = (
        await session.execute(
            select(
                OutgoingPost.channel_id,
                OutgoingPost.dm_user_id,
                OutgoingPost.root_id,
                OutgoingPost.scheduled_at,
                OutgoingPost.content,
            ).where(OutgoingPost.user_id == user_id, OutgoingPost.card_id.is_(None))
        )
    ).all()
    return {
        (channel_id, dm_user_id, root_id, _norm_dt(scheduled_at), content)
        for channel_id, dm_user_id, root_id, scheduled_at, content in rows
    }


async def _existing_card_keys(
    session: AsyncSession, user_id: uuid.UUID
) -> set[tuple[uuid.UUID, str | None, str]]:
    """(card_id, scheduled_at, content) of the user's existing card-bound rows.

    Content-shaped on purpose: live rows carry a UI-generated idempotency_key
    while imported rows land with None, so an idempotency-based key would never
    match and a re-imported pending scheduled post would fire twice.
    """
    rows = (
        await session.execute(
            select(OutgoingPost.card_id, OutgoingPost.scheduled_at, OutgoingPost.content).where(
                OutgoingPost.user_id == user_id, OutgoingPost.card_id.is_not(None)
            )
        )
    ).all()
    return {
        (card_id, _norm_dt(scheduled_at), content)
        for card_id, scheduled_at, content in rows
        if card_id is not None
    }


async def _cards_with_draft(session: AsyncSession, user_id: uuid.UUID) -> set[uuid.UUID]:
    """card_ids that already hold their one draft (ux_outgoing_one_draft_per_card)."""
    rows = (
        await session.execute(
            select(OutgoingPost.card_id).where(
                OutgoingPost.user_id == user_id,
                OutgoingPost.card_id.is_not(None),
                OutgoingPost.state == OutgoingState.DRAFT,
            )
        )
    ).all()
    return {row[0] for row in rows if row[0] is not None}


async def _insert_outgoing_posts(
    session: AsyncSession,
    user_id: uuid.UUID,
    bundle: PlainBundle,
    *,
    mode: Literal["merge", "replace"],
    card_id_map: dict[uuid.UUID, uuid.UUID],
) -> None:
    """Insert outgoing posts from the bundle.

    `card_id_map` translates the bundle's card_id values to the actual
    db ids (which differ because cards get fresh UUIDs on insert; see
    _insert_new_cards). Outgoing posts whose card was not imported (e.g.
    because the bundle's card record was missing) are skipped to avoid
    foreign-key failures.

    Outgoing posts also get a fresh UUID on every insert. Merge-mode
    dedup is on content-shaped keys: imported rows always land with
    idempotency_key=None while live rows carry a UI-generated key, so the
    idempotency key cannot identify a re-imported row.
    """
    if not bundle.data.outgoing_posts:
        return

    # An outbox row must send via the same server its card belongs to.
    rows = (
        await session.execute(
            select(Card.id, Card.account_id).where(Card.id.in_(set(card_id_map.values())))
        )
    ).all()
    card_account: dict[uuid.UUID, uuid.UUID | None] = {r[0]: r[1] for r in rows}
    # New-message rows route through the user's single connected MM account; with
    # zero or several there is no unambiguous route (see _single_mm_account_id).
    default_account_id = await _single_mm_account_id(session, user_id)

    if mode == "merge":
        # Dedup keys for a second import, same keys _post_will_skip uses for the
        # preview count. Card rows key on (card_id, scheduled_at, content),
        # card-less rows on (channel_id, dm_user_id, root_id, scheduled_at, content).
        existing_card_keys = await _existing_card_keys(session, user_id)
        existing_new_message = await _existing_new_message_keys(session, user_id)
        # One draft per card (ux_outgoing_one_draft_per_card): a second insert
        # would raise an IntegrityError that aborts the whole import.
        cards_with_draft = await _cards_with_draft(session, user_id)
    else:
        existing_card_keys = set()
        existing_new_message = set()
        cards_with_draft = set()

    for record in bundle.data.outgoing_posts:
        if record.card_id is not None:
            # Skip if the referenced card was not imported (no entry in the map).
            if record.card_id not in card_id_map:
                continue
            new_card_id = card_id_map[record.card_id]
            if (
                mode == "merge"
                and (new_card_id, _norm_dt(record.scheduled_at), record.content)
                in existing_card_keys
            ):
                continue
            if record.state == OutgoingState.DRAFT:
                if new_card_id in cards_with_draft:
                    continue
                cards_with_draft.add(new_card_id)
            # The bundle's channel_id is ignored on a card row: it routes on its
            # card at send time and ck_outgoing_route_is_card_or_channel forbids
            # carrying one.
            session.add(
                OutgoingPost(
                    id=uuid.uuid4(),
                    user_id=user_id,
                    card_id=new_card_id,
                    account_id=card_account.get(new_card_id),
                    destination=OutgoingDestination(record.destination),
                    state=OutgoingState(record.state),
                    content=record.content,
                    scheduled_at=record.scheduled_at,
                    sequence=record.sequence,
                    abort_on_thread_change=record.abort_on_thread_change,
                    mark_card_done_on_send=record.mark_card_done_on_send,
                    idempotency_key=None,
                    created_at=record.created_at,
                    updated_at=record.updated_at,
                )
            )
            continue

        # New-message row. Only a draft may lack a channel (a DM target with no
        # channel yet, or no target at all); any other state is unroutable.
        if record.channel_id is None and record.state != OutgoingState.DRAFT:
            continue
        if mode == "merge" and _new_message_key(record) in existing_new_message:
            continue
        state = OutgoingState(record.state)
        reason: CancellationReason | None = None
        detail: str | None = None
        # A scheduled row with no route cannot satisfy the invariant and would sit
        # unclaimable in the loop; land it straight in Verzendproblemen instead,
        # with the same reason/detail as the runner's no-account path.
        if state == OutgoingState.SCHEDULED and default_account_id is None:
            state = OutgoingState.FAILED
            reason = CancellationReason.TOKEN_EXPIRED
            detail = "geen Mattermost-account gekoppeld"
        session.add(
            OutgoingPost(
                id=uuid.uuid4(),
                user_id=user_id,
                card_id=None,
                account_id=default_account_id,
                channel_id=record.channel_id,
                channel_type=(
                    ChannelType(record.channel_type) if record.channel_type is not None else None
                ),
                channel_display_name=record.channel_display_name,
                team_display_name=record.team_display_name,
                dm_user_id=record.dm_user_id,
                dm_display_name=record.dm_display_name,
                root_id=record.root_id,
                state=state,
                content=record.content,
                scheduled_at=record.scheduled_at,
                sequence=record.sequence,
                abort_on_thread_change=record.abort_on_thread_change,
                mark_card_done_on_send=record.mark_card_done_on_send,
                cancellation_reason=reason,
                cancellation_detail=detail,
                idempotency_key=None,
                created_at=record.created_at,
                updated_at=record.updated_at,
            )
        )


async def _expire_overdue_scheduled_posts(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Convert any scheduled post with scheduled_at in the past to failed state.

    This handles the case where a bundle was exported with future-scheduled posts
    that are now overdue at import time. The posts appear in the UI as failed
    (with a verzendprobleem indicator) so the user can reschedule them.

    Uses synchronize_session="fetch" so the ORM identity map stays consistent
    without a separate expire/refresh call.
    """
    now = datetime.now(UTC)
    await session.execute(
        update(OutgoingPost)
        .where(
            OutgoingPost.user_id == user_id,
            OutgoingPost.state == OutgoingState.SCHEDULED,
            OutgoingPost.scheduled_at < now,
        )
        .values(
            state=OutgoingState.FAILED,
            cancellation_reason=CancellationReason.SCHEDULE_EXPIRED,
            last_error="Verzendmoment verlopen tijdens import",
            updated_at=now,
        )
        .execution_options(synchronize_session="fetch"),
    )


async def _apply_replace_settings(
    session: AsyncSession, user_id: uuid.UUID, settings: SettingsRecord
) -> None:
    """Replace mode: overwrite all settings fields from the bundle."""
    row = await settings_service.get_settings_row(session, user_id)
    row.sync_interval_seconds = settings.sync_interval_seconds
    row.theme = Theme(settings.theme)
    row.open_links_in_desktop_app = settings.open_links_in_desktop_app
    row.shortcuts_enabled = settings.shortcuts_enabled
    row.group_unread_by_team = settings.group_unread_by_team
    row.spellcheck_enabled = settings.spellcheck_enabled


async def _apply_settings_partial(
    session: AsyncSession,
    user_id: uuid.UUID,
    settings: SettingsRecord,
    keys: list[str],
) -> None:
    """Merge mode: overwrite only the listed settings keys."""
    row = await settings_service.get_settings_row(session, user_id)
    if "sync_interval_seconds" in keys:
        row.sync_interval_seconds = settings.sync_interval_seconds
    if "theme" in keys:
        row.theme = Theme(settings.theme)
    if "open_links_in_desktop_app" in keys:
        row.open_links_in_desktop_app = settings.open_links_in_desktop_app
    if "shortcuts_enabled" in keys:
        row.shortcuts_enabled = settings.shortcuts_enabled
    if "group_unread_by_team" in keys:
        row.group_unread_by_team = settings.group_unread_by_team
    if "spellcheck_enabled" in keys:
        row.spellcheck_enabled = settings.spellcheck_enabled


def _audit_detail(diff: ImportResponse, mode: str) -> dict:
    """Build the detail_json for the audit event. No card-IDs, no content."""
    detail: dict = {
        "cards_added": diff.cards.added,
        "cards_skipped_existing": diff.cards.skipped_existing,
        "drafts_added": diff.drafts.added,
        "scheduled_added": diff.scheduled.added,
        "scheduled_schedule_expired": diff.scheduled.schedule_expired,
        "settings_applied": list(diff.settings_applied),
    }
    if mode == "replace" and diff.replaced_existing is not None:
        detail["cards_replaced_existing"] = diff.replaced_existing.cards
        detail["drafts_replaced_existing"] = diff.replaced_existing.drafts
        detail["scheduled_replaced_existing"] = diff.replaced_existing.scheduled
    return detail
