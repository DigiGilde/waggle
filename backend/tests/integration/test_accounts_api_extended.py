"""Extra coverage for waggle.api.accounts.

Existing test_accounts_api.py covers:
- list when no account exists
- put with invalid token shape (422)
- put with SSRF-unsafe base URL (422)
- put happy-path (with stub verify) and the 422 branch when verify_token
  raises MattermostTokenInvalidError
- delete happy path

Missing branches:
- list when an MM account is connected (return populated AccountStatus)
- put when verify_token raises a non-token Exception (line 78-79)
- put unknown provider (line 65 -> 400)
- delete unknown provider (line 111 -> 400)
- delete when account is connected (line 114 -> {"deleted": True})
"""

from __future__ import annotations

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.models import ConnectedAccount


async def _seed_connected_account(
    session,
    user_id: str,
    *,
    status: str = "ok",
    status_detail: str | None = None,
) -> ConnectedAccount:
    secret = get_settings().secret_key.get_secret_value()
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        token_encrypted=encrypt_token("placeholder-token-12345", secret),
        meta={"username": "rob", "user_id": "u1", "base_url": "https://mm.example/api/v4"},
        status=status,
        status_detail=status_detail,
    )
    session.add(account)
    await session.commit()
    return account


# ---------------------------------------------------------------------------
# list_accounts: connected case (lines 43-52)
# ---------------------------------------------------------------------------


async def test_list_accounts_returns_connected_account(logged_in_client, session, user_id) -> None:
    """When an MM account exists, list returns connected=True with username."""
    await _seed_connected_account(session, user_id)
    r = await logged_in_client.get("/api/accounts")
    assert r.status_code == 200
    body = r.json()
    accounts = body["accounts"]
    assert len(accounts) == 1
    a = accounts[0]
    assert a["provider"] == "mattermost"
    assert a["connected"] is True
    assert a["status"] == "ok"
    assert a["username"] == "rob"


async def test_list_accounts_handles_account_with_empty_meta(
    logged_in_client, session, user_id
) -> None:
    """Account.meta is an empty dict -> username is None (lines 43-52, conditional)."""
    secret = get_settings().secret_key.get_secret_value()
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        token_encrypted=encrypt_token("placeholder-token-12345", secret),
        meta={},  # empty - the `a.meta.get("username") if a.meta else None` branch
        status="ok",
    )
    session.add(account)
    await session.commit()

    r = await logged_in_client.get("/api/accounts")
    assert r.status_code == 200
    a = r.json()["accounts"][0]
    assert a["connected"] is True
    assert a["username"] is None


async def test_list_accounts_handles_account_with_falsy_meta(
    logged_in_client, session, user_id
) -> None:
    """When meta is None we still return connected, with username=None."""
    secret = get_settings().secret_key.get_secret_value()
    # meta=None is the JSON-null case from a legacy migration.
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        token_encrypted=encrypt_token("placeholder-token-12345", secret),
        meta=None,
        status="ok",
    )
    session.add(account)
    await session.commit()

    r = await logged_in_client.get("/api/accounts")
    assert r.status_code == 200
    a = r.json()["accounts"][0]
    assert a["connected"] is True
    assert a["username"] is None


# ---------------------------------------------------------------------------
# set_account: unknown provider, generic verify error (lines 65, 78-79, 94)
# ---------------------------------------------------------------------------


async def test_put_unknown_provider_returns_400(logged_in_client) -> None:
    r = await logged_in_client.put(
        "/api/accounts/google",
        json={"token": "abcdefghij12345"},
    )
    assert r.status_code == 400
    assert r.json()["detail"] == "unknown provider"


async def test_put_account_generic_verify_error_returns_422_with_type_name(
    logged_in_client, monkeypatch
) -> None:
    """verify_token raises non-token Exception -> 422 with type name (api/accounts.py:78-79)."""
    from waggle.integrations import mattermost as mm_module

    class CustomNetworkBoomError(Exception):
        pass

    async def fake_verify(self):
        raise CustomNetworkBoomError("internal-host-leak.example")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)

    r = await logged_in_client.put(
        "/api/accounts/mattermost",
        json={"token": "abcdefghij12345"},
    )
    assert r.status_code == 422
    detail = r.json()["detail"]
    # The detail mentions only the exception class name - the message is omitted.
    assert "CustomNetworkBoomError" in detail
    assert "internal-host-leak" not in detail


async def test_put_account_returns_account_status_with_username(
    logged_in_client, monkeypatch
) -> None:
    """Happy path returns AccountStatus(connected=True, username from MM)."""
    from waggle.integrations import mattermost as mm_module
    from waggle.integrations.mattermost import MMUser

    async def fake_verify(self):
        return MMUser(id="user-1", username="alice", display_name="Alice")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)

    r = await logged_in_client.put(
        "/api/accounts/mattermost",
        json={"token": "abcdefghij12345"},
    )
    assert r.status_code == 200
    body = r.json()
    assert body == {
        "provider": "mattermost",
        "connected": True,
        "status": "ok",
        "status_detail": None,
        "username": "alice",
        "last_verified_at": body["last_verified_at"],
    }
    assert body["last_verified_at"] is not None


# ---------------------------------------------------------------------------
# delete_account: unknown provider, return shape (lines 111, 114)
# ---------------------------------------------------------------------------


async def test_delete_unknown_provider_returns_400(logged_in_client) -> None:
    r = await logged_in_client.delete("/api/accounts/google")
    assert r.status_code == 400
    assert r.json()["detail"] == "unknown provider"


async def test_delete_returns_deleted_true_when_account_present(
    logged_in_client, session, user_id
) -> None:
    """delete returns {"deleted": True} when the account row existed (line 114)."""
    await _seed_connected_account(session, user_id)
    r = await logged_in_client.delete("/api/accounts/mattermost")
    assert r.status_code == 200
    assert r.json() == {"deleted": True}


async def test_delete_returns_deleted_false_when_no_account(logged_in_client) -> None:
    """delete returns {"deleted": False} when there was nothing to delete."""
    r = await logged_in_client.delete("/api/accounts/mattermost")
    assert r.status_code == 200
    assert r.json() == {"deleted": False}
