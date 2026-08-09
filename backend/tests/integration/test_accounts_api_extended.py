"""Extra coverage for waggle.api.accounts.

Existing test_accounts_api.py covers:
- list when no account exists
- create with invalid token shape (422)
- create with SSRF-unsafe base URL (422)
- update happy-path (with stub verify) and the 422 branch when verify_token
  raises MattermostTokenInvalidError
- delete happy path

Missing branches:
- list when an MM account is connected (return populated AccountStatusResponse)
- update when verify_token raises a non-token Exception (generic 422)
- update unknown account id -> 404
- delete unknown account id -> {"deleted": False}
- delete when account is connected -> {"deleted": True}
"""

from __future__ import annotations

import uuid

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
        base_url="https://mm.example/api/v4",
        token_encrypted=encrypt_token("placeholder-token-12345", secret),
        meta={"username": "rob", "user_id": "u1", "base_url": "https://mm.example/api/v4"},
        status=status,
        status_detail=status_detail,
    )
    session.add(account)
    await session.commit()
    return account


# ---------------------------------------------------------------------------
# list_accounts: connected case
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
    assert a["base_url"] == "https://mm.example/api/v4"


async def test_list_accounts_handles_account_with_empty_meta(
    logged_in_client, session, user_id
) -> None:
    """Account.meta is an empty dict -> username is None."""
    secret = get_settings().secret_key.get_secret_value()
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example/api/v4",
        token_encrypted=encrypt_token("placeholder-token-12345", secret),
        meta={},  # empty - the `meta.get("username")` branch returns None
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
        base_url="https://mm.example/api/v4",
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
# update_account: unknown id (404), generic verify error (422)
# ---------------------------------------------------------------------------


async def test_put_unknown_provider_returns_400(logged_in_client) -> None:
    """PUT is keyed by account id now; an unknown id returns 404."""
    r = await logged_in_client.put(
        f"/api/accounts/{uuid.uuid4()}",
        json={"token": "abcdefghij12345"},
    )
    assert r.status_code == 404
    assert r.json()["detail"] == "account not found"


async def test_put_account_generic_verify_error_returns_502_with_type_name(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """verify_token raises non-token Exception -> 502 with type name only."""
    from waggle.integrations import mattermost as mm_module

    account = await _seed_connected_account(session, user_id)

    class CustomNetworkBoomError(Exception):
        pass

    async def fake_verify(self):
        raise CustomNetworkBoomError("internal-host-leak.example")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)

    r = await logged_in_client.put(
        f"/api/accounts/{account.id}",
        json={"token": "abcdefghij12345"},
    )
    assert r.status_code == 502
    detail = r.json()["detail"]
    # The detail mentions only the exception class name - the message is omitted.
    assert "CustomNetworkBoomError" in detail
    assert "internal-host-leak" not in detail


async def test_put_account_returns_account_status_with_username(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """Happy path returns AccountStatusResponse(connected=True, username from MM)."""
    from waggle.integrations import mattermost as mm_module
    from waggle.integrations.mattermost import MMUser

    account = await _seed_connected_account(session, user_id)

    async def fake_verify(self):
        return MMUser(id="user-1", username="alice", display_name="Alice")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)

    r = await logged_in_client.put(
        f"/api/accounts/{account.id}",
        json={"token": "abcdefghij12345"},
    )
    assert r.status_code == 200
    body = r.json()
    assert body == {
        "id": str(account.id),
        "provider": "mattermost",
        "connected": True,
        "base_url": "https://mm.example/api/v4",
        "label": body["label"],
        "status": "ok",
        "status_detail": None,
        "username": "alice",
        "last_verified_at": body["last_verified_at"],
    }
    assert body["last_verified_at"] is not None


# ---------------------------------------------------------------------------
# delete_account: unknown id, return shape
# ---------------------------------------------------------------------------


async def test_delete_unknown_provider_returns_400(logged_in_client) -> None:
    """DELETE is keyed by account id now; an unknown id returns deleted=False."""
    r = await logged_in_client.delete(f"/api/accounts/{uuid.uuid4()}")
    assert r.status_code == 200
    assert r.json() == {"deleted": False}


async def test_delete_returns_deleted_true_when_account_present(
    logged_in_client, session, user_id
) -> None:
    """delete returns {"deleted": True} when the account row existed."""
    account = await _seed_connected_account(session, user_id)
    r = await logged_in_client.delete(f"/api/accounts/{account.id}")
    assert r.status_code == 200
    assert r.json() == {"deleted": True}


async def test_delete_returns_deleted_false_when_no_account(logged_in_client) -> None:
    """delete returns {"deleted": False} when there was nothing to delete."""
    r = await logged_in_client.delete(f"/api/accounts/{uuid.uuid4()}")
    assert r.status_code == 200
    assert r.json() == {"deleted": False}
