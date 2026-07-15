"""Card-less rows through the export/import path.

A card-less outgoing post (a "new message") has no parent card to take a route
from. Import resolves the route from the user's single connected Mattermost
account; with zero or several it lands the row straight in Verzendproblemen.
"""

import json
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from waggle.models import ConnectedAccount, OutgoingPost, SettingsRow
from waggle.models.outgoing_post import STATE_FAILED, STATE_SCHEDULED
from waggle.schemas.portable_data import (
    BundleData,
    OutgoingPostRecord,
    PlainBundle,
    SettingsRecord,
)
from waggle.services.export_service import build_export_bundle
from waggle.services.import_service import _norm_dt, perform_import


def test_norm_dt_canonicalises_naive_and_aware() -> None:
    aware = datetime(2026, 1, 2, 10, 0, tzinfo=UTC)
    naive = datetime(2026, 1, 2, 10, 0)  # noqa: DTZ001 - tz-naive DB read, assumed UTC
    assert _norm_dt(None) is None
    assert _norm_dt(aware) == _norm_dt(naive)
    assert _norm_dt(aware) == "2026-01-02T10:00:00+00:00"


_CHAN = "channelaaaaaaaaaaaaaaaaaaaa"
_FUTURE = datetime.now(UTC) + timedelta(days=3)


def _bundle(outgoing_posts: list[dict]) -> PlainBundle:
    return PlainBundle(
        format_version=1,
        exported_at=datetime.now(UTC),
        data=BundleData(
            cards=[],
            settings=SettingsRecord(
                sync_interval_seconds=600, theme="dark", open_links_in_desktop_app=False
            ),
            outgoing_posts=[OutgoingPostRecord.model_validate(p) for p in outgoing_posts],
        ),
    )


def _cardless_post(**overrides) -> dict:
    now = datetime.now(UTC)
    base = {
        "id": "op-1",
        "card_id": None,
        "channel_id": _CHAN,
        "channel_type": "O",
        "channel_display_name": "ontwikkeling",
        "team_display_name": "Team A",
        "state": "scheduled",
        "content": "hallo team",
        "scheduled_at": _FUTURE,
        "created_at": now,
        "updated_at": now,
    }
    base.update(overrides)
    return base


def _body(bundle: PlainBundle, mode: str = "merge") -> bytes:
    return json.dumps({"mode": mode, "bundle": json.loads(bundle.model_dump_json())}).encode()


async def _add_account(session, user_id: str, base_url: str) -> ConnectedAccount:
    acc = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=base_url,
        token_encrypted=b"enc",
        meta={},
        status="ok",
    )
    session.add(acc)
    await session.flush()
    return acc


async def _outgoing(session, user_id):
    return (
        (await session.execute(select(OutgoingPost).where(OutgoingPost.user_id == user_id)))
        .scalars()
        .all()
    )


async def test_single_account_routes_and_schedules(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    acc = await _add_account(session, user_id, "https://mm.example")
    await session.commit()

    await perform_import(
        session, _body(_bundle([_cardless_post()])), user_id=user_id, dry_run=False
    )

    rows = await _outgoing(session, user_id)
    assert len(rows) == 1
    row = rows[0]
    assert row.card_id is None
    assert row.account_id == acc.id
    assert row.state == STATE_SCHEDULED
    assert row.channel_id == _CHAN
    assert row.channel_display_name == "ontwikkeling"
    assert row.team_display_name == "Team A"


async def test_no_account_lands_scheduled_row_as_failed(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    await session.commit()  # zero connected accounts

    await perform_import(
        session, _body(_bundle([_cardless_post()])), user_id=user_id, dry_run=False
    )

    rows = await _outgoing(session, user_id)
    assert len(rows) == 1
    assert rows[0].state == STATE_FAILED
    assert rows[0].account_id is None
    assert rows[0].cancellation_detail == "geen Mattermost-account gekoppeld"


async def test_multiple_accounts_land_scheduled_row_as_failed(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    await _add_account(session, user_id, "https://a.example")
    await _add_account(session, user_id, "https://b.example")
    await session.commit()

    await perform_import(
        session, _body(_bundle([_cardless_post()])), user_id=user_id, dry_run=False
    )

    rows = await _outgoing(session, user_id)
    assert len(rows) == 1
    assert rows[0].state == STATE_FAILED
    assert rows[0].account_id is None


async def test_record_without_a_channel_is_skipped(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    bundle = _bundle([_cardless_post(state="draft", channel_id=None, scheduled_at=None)])
    await perform_import(session, _body(bundle), user_id=user_id, dry_run=False)

    assert await _outgoing(session, user_id) == []


async def test_merge_dedupes_card_less_on_channel_time_content(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    await _add_account(session, user_id, "https://mm.example")
    await session.commit()

    body = _body(_bundle([_cardless_post()]))
    await perform_import(session, body, user_id=user_id, dry_run=False)
    # Importing the same bundle again must not add a second copy.
    result = await perform_import(session, body, user_id=user_id, dry_run=False)

    rows = await _outgoing(session, user_id)
    assert len(rows) == 1
    # The preview count stays in step with the insert: nothing added the second time.
    assert result.scheduled.added == 0
    assert result.scheduled.skipped_existing == 1


async def test_export_includes_card_less_channel_fields(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    acc = await _add_account(session, user_id, "https://mm.example")
    session.add(
        OutgoingPost(
            user_id=user_id,
            card_id=None,
            account_id=acc.id,
            channel_id=_CHAN,
            channel_type="O",
            channel_display_name="ontwikkeling",
            team_display_name="Team A",
            state=STATE_SCHEDULED,
            content="hallo",
            scheduled_at=_FUTURE,
        )
    )
    await session.commit()

    bundle = await build_export_bundle(session, user_id)
    assert len(bundle.data.outgoing_posts) == 1
    rec = bundle.data.outgoing_posts[0]
    assert rec.card_id is None
    assert rec.channel_id == _CHAN
    assert rec.channel_type == "O"
    assert rec.channel_display_name == "ontwikkeling"
    assert rec.team_display_name == "Team A"


async def test_two_card_less_drafts_in_one_bundle_keep_only_one(session, user_id) -> None:
    """The per-user singleton index would otherwise raise and abort the whole import."""
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    bundle = _bundle(
        [
            _cardless_post(id="d1", state="draft", scheduled_at=None, content="eerste"),
            _cardless_post(id="d2", state="draft", scheduled_at=None, content="tweede"),
        ]
    )
    await perform_import(session, _body(bundle), user_id=user_id, dry_run=False)

    rows = await _outgoing(session, user_id)
    assert len(rows) == 1
    assert rows[0].state == "draft"


async def test_card_less_draft_skipped_when_user_already_has_one(session, user_id) -> None:
    session.add(SettingsRow(user_id=user_id))
    session.add(
        OutgoingPost(
            user_id=user_id, card_id=None, state="draft", content="bestaand", channel_id=_CHAN
        )
    )
    await session.commit()

    bundle = _bundle([_cardless_post(state="draft", scheduled_at=None, content="nieuw")])
    await perform_import(session, _body(bundle), user_id=user_id, dry_run=False)

    rows = await _outgoing(session, user_id)
    assert len(rows) == 1
    assert rows[0].content == "bestaand"  # the incoming draft was skipped, not added


async def test_replace_mode_does_not_count_a_targetless_record(session, user_id) -> None:
    """A card-less record with no channel is dropped by _insert, so the replace-mode
    'added' preview must not count it either."""
    session.add(SettingsRow(user_id=user_id))
    await session.commit()

    bundle = _bundle([_cardless_post(state="draft", channel_id=None, scheduled_at=None)])
    result = await perform_import(
        session, _body(bundle, mode="replace"), user_id=user_id, dry_run=False
    )

    assert await _outgoing(session, user_id) == []
    assert result.drafts.added == 0


def test_over_length_channel_type_is_rejected_by_the_schema() -> None:
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        OutgoingPostRecord.model_validate(_cardless_post(channel_type="XYZ"))  # String(2)
