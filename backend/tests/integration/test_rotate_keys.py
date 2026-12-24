"""Integration test for `waggle rotate-keys`: re-encrypt all account/oidc tokens
from the old WAGGLE_SECRET_KEY to a new one. Verifies idempotent re-encryption
and post-rotation decryptability with the new key only.

The async helper `_rotate_keys_async` is called directly (bypassing
`asyncio.run`) because pytest-asyncio already manages the event loop.
The CLI wrapper is smoke-tested separately with `_rotate_keys_async` stubbed,
so that `asyncio.run()` inside it doesn't conflict with the test loop.
"""

import base64
import secrets

import pytest

from waggle.admin_cli import _rotate_keys_async
from waggle.crypto import decrypt_oidc_token, decrypt_token, encrypt_oidc_token, encrypt_token
from waggle.models import ConnectedAccount, OidcSession, User


def _new_key() -> str:
    return base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii").rstrip("=")


async def test_rotate_keys_re_encrypts_all_tokens(session):
    """rotate-keys re-encrypts ConnectedAccount + OidcSession tokens and reports counts."""
    old_key = _new_key()
    new_key = _new_key()

    # Seed: a user with an account (Mattermost token) + an oidc_session (3 tokens).
    user = User(oidc_sub="test-sub-rotate", email="t@x.example")
    session.add(user)
    await session.flush()

    account = ConnectedAccount(
        user_id=user.id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=encrypt_token("mm-secret-token", old_key),
        meta={},
    )
    session.add(account)

    from datetime import UTC, datetime, timedelta

    expires_at = datetime.now(UTC) + timedelta(hours=1)
    oidc = OidcSession(
        user_id=user.id,
        keycloak_sid="kc-sid-rotate",
        access_token_encrypted=encrypt_oidc_token("a-tok", old_key),
        refresh_token_encrypted=encrypt_oidc_token("r-tok", old_key),
        id_token_encrypted=encrypt_oidc_token("i-tok", old_key),
        expires_at=expires_at,
    )
    session.add(oidc)
    await session.commit()

    # Call the async helper directly - both test and helper share the same
    # singleton session factory.
    await _rotate_keys_async(old_key, new_key)

    # Verify: rows are now decryptable with the new key only.
    await session.refresh(account)
    await session.refresh(oidc)
    assert decrypt_token(account.token_encrypted, new_key) == "mm-secret-token"
    assert decrypt_oidc_token(oidc.refresh_token_encrypted, new_key) == "r-tok"
    assert decrypt_oidc_token(oidc.access_token_encrypted, new_key) == "a-tok"
    assert decrypt_oidc_token(oidc.id_token_encrypted, new_key) == "i-tok"


async def test_rotate_keys_idempotent(session):
    """Re-running rotate-keys met dezelfde from/to mag niet falen op
    al-gemigreerde rows (probe-decrypt met new key + skip)."""
    old_key = _new_key()
    new_key = _new_key()

    user = User(oidc_sub="x-idem-rotate", email="x@x.example")
    session.add(user)
    await session.flush()
    session.add(
        ConnectedAccount(
            user_id=user.id,
            provider="mattermost",
            base_url="https://chat.example.com",
            token_encrypted=encrypt_token("t", old_key),
            meta={},
        )
    )
    await session.commit()

    await _rotate_keys_async(old_key, new_key)
    await _rotate_keys_async(old_key, new_key)  # second run must not crash


def test_rotate_keys_cli_help_smoke(capsys):
    """Smoke test: the CLI shows --help without crashing. argparse exits 0 on
    --help, via SystemExit."""
    import pytest

    from waggle.admin_cli import main as cli_main

    with pytest.raises(SystemExit) as exc:
        cli_main(["rotate-keys", "--help"])
    assert exc.value.code == 0

    out = capsys.readouterr().out
    assert "--from" in out
    assert "--to" in out


def test_rotate_keys_cli_requires_both_keys(capsys):
    """Omitting --to is a usage error (exit 2), not a run with a missing key."""
    import pytest

    from waggle.admin_cli import main as cli_main

    with pytest.raises(SystemExit) as exc:
        cli_main(["rotate-keys", "--from", "OLD"])
    assert exc.value.code == 2
    assert "--to" in capsys.readouterr().err


async def test_rotate_keys_warns_on_undecryptable_account(session, capsys):
    """A ConnectedAccount whose token decrypts neither with --from nor --to
    is warned about and skipped; the rotation as a whole still completes."""
    old_key = _new_key()
    new_key = _new_key()
    other_key = _new_key()  # token was encrypted with this third key by mistake

    user = User(oidc_sub="x-corrupt-acc", email="c@x.example")
    session.add(user)
    await session.flush()
    session.add(
        ConnectedAccount(
            user_id=user.id,
            provider="mattermost",
            base_url="https://chat.example.com",
            token_encrypted=encrypt_token("orphan", other_key),  # neither --from nor --to
            meta={},
        )
    )
    await session.commit()

    await _rotate_keys_async(old_key, new_key)

    out = capsys.readouterr().out
    assert "WARNING: account" in out
    assert "cannot decrypt with --from" in out


async def test_rotate_keys_warns_on_undecryptable_oidc_field(session, capsys):
    """An OidcSession field whose ciphertext decrypts neither with --from nor
    --to is warned about and skipped. Other fields on the same row still
    rotate normally."""
    old_key = _new_key()
    new_key = _new_key()
    other_key = _new_key()

    user = User(oidc_sub="x-corrupt-oidc", email="o@x.example")
    session.add(user)
    await session.flush()
    from datetime import UTC, datetime, timedelta

    session.add(
        OidcSession(
            user_id=user.id,
            keycloak_sid="kc-corrupt",
            access_token_encrypted=encrypt_oidc_token("a", old_key),
            refresh_token_encrypted=encrypt_oidc_token("r", other_key),  # corrupt
            id_token_encrypted=encrypt_oidc_token("i", old_key),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        )
    )
    await session.commit()

    await _rotate_keys_async(old_key, new_key)

    out = capsys.readouterr().out
    assert "WARNING: session" in out
    assert "refresh_token_encrypted undecryptable" in out


async def test_rotate_keys_skips_empty_oidc_field(session):
    """When an OidcSession field is empty (e.g. id_token_encrypted is NULL),
    the rotation loop just skips it - no warning, no crash."""
    old_key = _new_key()
    new_key = _new_key()

    user = User(oidc_sub="x-empty-oidc", email="e@x.example")
    session.add(user)
    await session.flush()
    from datetime import UTC, datetime, timedelta

    oidc = OidcSession(
        user_id=user.id,
        keycloak_sid="kc-empty",
        access_token_encrypted=encrypt_oidc_token("a", old_key),
        refresh_token_encrypted=encrypt_oidc_token("r", old_key),
        id_token_encrypted=b"",  # empty
        expires_at=datetime.now(UTC) + timedelta(hours=1),
    )
    session.add(oidc)
    await session.commit()

    await _rotate_keys_async(old_key, new_key)

    await session.refresh(oidc)
    # Filled fields rotated, empty stays empty.
    assert decrypt_oidc_token(oidc.access_token_encrypted, new_key) == "a"
    assert oidc.id_token_encrypted == b""


async def test_rotate_keys_idempotent_on_oidc_session(session):
    """A second run after a successful OidcSession rotation must probe-decrypt
    with --to and increment `skipped`. Covers the OidcSession-already-migrated
    code path (separate from the account-idempotency test above)."""
    old_key = _new_key()
    new_key = _new_key()

    user = User(oidc_sub="x-oidc-idem", email="oi@x.example")
    session.add(user)
    await session.flush()
    from datetime import UTC, datetime, timedelta

    session.add(
        OidcSession(
            user_id=user.id,
            keycloak_sid="kc-oidc-idem",
            access_token_encrypted=encrypt_oidc_token("a", old_key),
            refresh_token_encrypted=encrypt_oidc_token("r", old_key),
            id_token_encrypted=encrypt_oidc_token("i", old_key),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        )
    )
    await session.commit()

    await _rotate_keys_async(old_key, new_key)
    await _rotate_keys_async(old_key, new_key)  # second run: oidc rows already migrated


def test_rotate_keys_cli_runs_asyncio_entrypoint(monkeypatch):
    """`rotate_keys` wraps `_rotate_keys_async` in `asyncio.run()`. Covers the
    synchronous entrypoint line that the direct async tests skip. Stub the
    inner coroutine so we don't hit the DB twice."""
    from waggle import admin_cli
    from waggle.admin_cli import main as cli_main

    called: dict = {}

    async def stub(from_key: str, to_key: str) -> None:
        called["from"] = from_key
        called["to"] = to_key

    monkeypatch.setattr(admin_cli, "_rotate_keys_async", stub)

    cli_main(["rotate-keys", "--from", "OLD", "--to", "NEW"])
    assert called == {"from": "OLD", "to": "NEW"}


# ---------------------------------------------------------------------------
# Use of the utility is recorded
# ---------------------------------------------------------------------------


async def _rotation_rows(session):
    from sqlalchemy import select as sa_select

    from waggle.models import AuditEvent
    from waggle.models.audit_event import AuditEventType

    rows = await session.execute(
        sa_select(AuditEvent).where(AuditEvent.event_type == AuditEventType.ADMIN_KEY_ROTATION)
    )
    return list(rows.scalars().all())


async def test_a_rotation_writes_an_audit_row_with_its_counts(session):
    import os

    await _rotate_keys_async(os.environ["WAGGLE_SECRET_KEY"], _new_key())

    rows = await _rotation_rows(session)
    assert len(rows) == 1
    assert rows[0].user_id is None, "the CLI has no web user to attribute"
    assert rows[0].detail_json["tool"] == "rotate-keys"
    assert rows[0].detail_json["outcome"] == "success"
    assert "account_tokens" in rows[0].detail_json


async def test_a_failed_rotation_is_audited_from_a_session_of_its_own(session):
    """The success row dies with the rolled-back transaction; the failure must not."""
    from waggle.admin_cli import _audit_rotation_failure

    await _audit_rotation_failure("RuntimeError")

    rows = await _rotation_rows(session)
    assert len(rows) == 1
    assert rows[0].detail_json == {
        "tool": "rotate-keys",
        "outcome": "failure",
        "reason": "RuntimeError",
    }


def test_a_crashing_rotation_records_the_failure_and_re_raises(monkeypatch):
    """The sync wrapper owns the event loop, so the audit hop is stubbed here."""
    from waggle import admin_cli

    audited: list[str] = []

    async def boom(from_key: str, to_key: str) -> None:
        raise RuntimeError("halfway through")

    async def record(reason: str) -> None:
        audited.append(reason)

    monkeypatch.setattr(admin_cli, "_rotate_keys_async", boom)
    monkeypatch.setattr(admin_cli, "_audit_rotation_failure", record)

    with pytest.raises(RuntimeError, match="halfway through"):
        admin_cli.rotate_keys("OLD", "NEW")

    assert audited == ["RuntimeError"]


def test_the_cli_keeps_stdout_clean_when_logging_cannot_be_configured(monkeypatch, capsys):
    """`waggle generate-secrets >> .env` must stay pasteable on a fresh checkout."""
    from waggle import admin_cli

    def unloadable() -> None:
        raise RuntimeError("no WAGGLE_SECRET_KEY")

    monkeypatch.setattr("waggle.logging_config.configure_logging", unloadable)

    admin_cli.main(["generate-secrets"])

    captured = capsys.readouterr()
    assert captured.out.startswith("WAGGLE_SECRET_KEY=")
    assert "no WAGGLE_SECRET_KEY" in captured.err


async def test_an_unwritable_failure_row_is_swallowed(monkeypatch):
    """A dead database must surface as the rotation's error, not the audit's."""
    from waggle.admin_cli import _audit_rotation_failure

    def no_factory():
        raise RuntimeError("database gone")

    monkeypatch.setattr("waggle.db.get_session_factory", no_factory)

    await _audit_rotation_failure("RuntimeError")  # must not raise


def _raw_cards():
    import sqlalchemy as sa

    return sa.table(
        "cards",
        sa.column("id", sa.Uuid()),
        sa.column("source_data", sa.LargeBinary()),
        sa.column("notes", sa.LargeBinary()),
    )


async def test_rotate_keys_re_encrypts_content_columns(session, user_id):
    """The content columns rotate on raw bytes: the ORM types would decrypt
    with the process settings instead of --from/--to."""
    import json
    import os

    import sqlalchemy as sa

    from waggle.crypto import (
        CARD_CONTENT_DOMAIN,
        OUTGOING_CONTENT_DOMAIN,
        PLANNED_STATUS_DOMAIN,
        fernet_for_domain,
    )
    from waggle.models import Card, ConnectedAccount, OutgoingPost, PlannedStatus
    from waggle.models.base import utcnow

    # The ORM seeds under the process key, so that key is the rotation source.
    old_key = os.environ["WAGGLE_SECRET_KEY"]
    new_key = _new_key()

    card = Card(
        user_id=user_id,
        source="mattermost",
        source_id="p-rotate",
        source_data={"message": "geheim"},
        notes="notitie",
    )
    session.add(card)
    await session.flush()
    session.add(
        OutgoingPost(user_id=user_id, card_id=card.id, state="draft", content="concept", files=[])
    )
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=b"",
    )
    session.add(account)
    await session.flush()
    session.add(
        PlannedStatus(
            user_id=user_id,
            account_id=account.id,
            emoji="palm_tree",
            text="vakantie",
            starts_at=utcnow(),
        )
    )
    await session.commit()

    await _rotate_keys_async(old_key, new_key)

    raw_cards = _raw_cards()
    raw = (await session.execute(sa.select(raw_cards.c.source_data, raw_cards.c.notes))).one()
    card_f = fernet_for_domain(CARD_CONTENT_DOMAIN, new_key)
    assert json.loads(card_f.decrypt(bytes(raw[0]))) == {"message": "geheim"}
    assert card_f.decrypt(bytes(raw[1])).decode() == "notitie"

    out = sa.table("outgoing_posts", sa.column("content", sa.LargeBinary()))
    blob = (await session.execute(sa.select(out.c.content))).scalar_one()
    out_f = fernet_for_domain(OUTGOING_CONTENT_DOMAIN, new_key)
    assert out_f.decrypt(bytes(blob)).decode() == "concept"

    planned = sa.table("planned_statuses", sa.column("text", sa.LargeBinary()))
    blob = (await session.execute(sa.select(planned.c.text))).scalar_one()
    status_f = fernet_for_domain(PLANNED_STATUS_DOMAIN, new_key)
    assert status_f.decrypt(bytes(blob)).decode() == "vakantie"

    # Idempotent: a second run probes with --to and skips everything.
    await _rotate_keys_async(old_key, new_key)


async def test_rotate_keys_warns_on_undecryptable_content(session, user_id, capsys):
    import os

    import sqlalchemy as sa

    from waggle.models import Card

    card = Card(
        user_id=user_id,
        source="mattermost",
        source_id="p-junk",
        source_data={},
        notes="",
    )
    session.add(card)
    await session.commit()
    await session.execute(sa.update(_raw_cards()).values(notes=b"junk"))
    await session.commit()

    await _rotate_keys_async(os.environ["WAGGLE_SECRET_KEY"], _new_key())

    out = capsys.readouterr().out
    assert "WARNING" in out
    assert "notes" in out
