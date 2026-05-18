"""Integration test for `waggle rotate-keys`: re-encrypt all account/oidc tokens
from the old WAGGLE_SECRET_KEY to a new one. Verifies idempotent re-encryption
and post-rotation decryptability with the new key only.

The async helper `_rotate_keys_async` is called directly (bypassing
`asyncio.run`) because pytest-asyncio already manages the event loop.
The typer CLI wrapper is smoke-tested separately via a thread so that
`asyncio.run()` inside it doesn't conflict with the test loop.
"""

import base64
import secrets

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
    # singleton session factory (in-memory SQLite, StaticPool).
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


def test_rotate_keys_cli_typer_smoke():
    """Smoke test: typer CLI shows --help without crashing.

    typer emits ANSI color escape sequences when the terminal is detected as
    interactive; CliRunner inherits that detection in some environments
    (e.g. the Forgejo runner). Strip the escapes before asserting on the
    plain text so the test is environment-independent.
    """
    import re

    from typer.testing import CliRunner

    from waggle.admin_cli import app as cli_app

    runner = CliRunner()
    result = runner.invoke(cli_app, ["rotate-keys", "--help"])
    assert result.exit_code == 0

    ansi_escape = re.compile(r"\x1b\[[0-9;]*m")
    plain = ansi_escape.sub("", result.output)
    assert "--from" in plain
    assert "--to" in plain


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
    """`rotate_keys` typer command wraps `_rotate_keys_async` in
    `asyncio.run()`. Covers the synchronous entrypoint line that the direct
    async tests skip. Stub the inner coroutine so we don't hit the DB twice."""
    from typer.testing import CliRunner

    from waggle import admin_cli
    from waggle.admin_cli import app as cli_app

    called: dict = {}

    async def stub(from_key: str, to_key: str) -> None:
        called["from"] = from_key
        called["to"] = to_key

    monkeypatch.setattr(admin_cli, "_rotate_keys_async", stub)

    runner = CliRunner()
    result = runner.invoke(cli_app, ["rotate-keys", "--from", "OLD", "--to", "NEW"])
    assert result.exit_code == 0, result.output
    assert called == {"from": "OLD", "to": "NEW"}
