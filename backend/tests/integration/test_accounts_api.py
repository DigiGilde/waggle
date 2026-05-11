"""Integration tests for accounts endpoints."""

import pytest

from waggle.crypto import decrypt_token
from waggle.models import ConnectedAccount


async def test_list_accounts_empty_returns_disconnected_placeholders(logged_in_client) -> None:
    r = await logged_in_client.get("/api/accounts")
    assert r.status_code == 200
    data = r.json()
    providers = {a["provider"]: a for a in data["accounts"]}
    assert providers["mattermost"]["connected"] is False
    # Waggle is Mattermost-only; other providers do not appear.
    assert list(providers.keys()) == ["mattermost"]


async def test_put_account_rejects_invalid_token_shape(logged_in_client) -> None:
    r = await logged_in_client.put(
        "/api/accounts/mattermost",
        json={"token": "has whitespace in token"},
    )
    assert r.status_code == 422


async def test_put_account_rejects_too_short_token(logged_in_client) -> None:
    r = await logged_in_client.put("/api/accounts/mattermost", json={"token": "abc"})
    assert r.status_code == 422


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://digilab.overheid.nl/chat/api/v4",  # http not allowed
        "https://127.0.0.1/chat/api/v4",  # loopback
        "https://localhost/chat/api/v4",  # loopback by name
        "https://10.0.0.1/chat/api/v4",  # RFC1918
        "https://192.168.1.1/chat/api/v4",  # RFC1918
        "https://169.254.169.254/metadata",  # link-local (cloud metadata)
    ],
)
async def test_put_account_rejects_ssrf_base_url(logged_in_client, bad_url: str) -> None:
    r = await logged_in_client.put(
        "/api/accounts/mattermost",
        json={"token": "abcdefghij12345", "base_url": bad_url},
    )
    assert r.status_code == 422, f"{bad_url} should have failed"


async def test_put_account_mattermost_calls_api(logged_in_client, session, monkeypatch) -> None:
    """Stub MM verify so we can test that the token is stored encrypted."""
    from waggle.integrations import mattermost as mm_module
    from waggle.integrations.mattermost import MMUser

    async def fake_verify(self):
        return MMUser(id="user-1", username="rob", display_name="Robbert")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)

    token = "abcdef-valid-looking-token-12345"
    r = await logged_in_client.put("/api/accounts/mattermost", json={"token": token})
    assert r.status_code == 200, r.text

    # DB check: ciphertext in token_encrypted, not raw token.
    from sqlalchemy import select

    q = select(ConnectedAccount).where(ConnectedAccount.provider == "mattermost")
    acc = (await session.execute(q)).scalar_one()
    assert acc.token_encrypted != token.encode()
    assert b"abcdef" not in acc.token_encrypted  # raw token not present

    # Decrypt roundtrip.
    from waggle.config import get_settings

    secret = get_settings().secret_key.get_secret_value()
    decrypted = decrypt_token(acc.token_encrypted, secret)
    assert decrypted == token


async def test_put_account_invalid_token_returns_422(logged_in_client, monkeypatch) -> None:
    from waggle.integrations import mattermost as mm_module
    from waggle.integrations.mattermost import MattermostTokenInvalidError

    async def fake_verify(self):
        raise MattermostTokenInvalidError("bad")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)

    r = await logged_in_client.put("/api/accounts/mattermost", json={"token": "abcdefghij12345"})
    assert r.status_code == 422


async def test_delete_account_removes_row(logged_in_client, session, monkeypatch) -> None:
    from waggle.integrations import mattermost as mm_module
    from waggle.integrations.mattermost import MMUser

    async def fake_verify(self):
        return MMUser(id="user-1", username="rob", display_name="Robbert")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)

    await logged_in_client.put("/api/accounts/mattermost", json={"token": "abcdefghij12345"})
    r = await logged_in_client.delete("/api/accounts/mattermost")
    assert r.status_code == 200
    assert r.json()["deleted"] is True

    # Second delete → deleted False.
    r2 = await logged_in_client.delete("/api/accounts/mattermost")
    assert r2.json()["deleted"] is False
