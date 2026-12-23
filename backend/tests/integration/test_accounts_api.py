"""Integration tests for the multi-server accounts endpoints."""

import uuid

import pytest

from waggle.crypto import decrypt_token
from waggle.models import ConnectedAccount


def _stub_verify(monkeypatch, *, username: str = "rob") -> None:
    from waggle.integrations import mattermost as mm_module
    from waggle.integrations.mattermost import MMUser

    async def fake_verify(self):
        return MMUser(id="user-1", username=username, display_name="Robbert")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)


def _stub_client_config(monkeypatch, *, max_file_size: int | None, enabled: bool = True) -> None:
    from waggle.integrations import mattermost as mm_module
    from waggle.integrations.mattermost import MMServerLimits

    async def fake_config(self):
        return MMServerLimits(max_file_size=max_file_size, file_attachments_enabled=enabled)

    monkeypatch.setattr(mm_module.MattermostClient, "get_client_config", fake_config)


async def test_list_accounts_empty_returns_empty_list(logged_in_client) -> None:
    r = await logged_in_client.get("/api/accounts")
    assert r.status_code == 200
    assert r.json()["accounts"] == []


async def test_create_account_rejects_invalid_token_shape(logged_in_client) -> None:
    r = await logged_in_client.post("/api/accounts", json={"token": "has whitespace in token"})
    assert r.status_code == 422


async def test_create_account_rejects_too_short_token(logged_in_client) -> None:
    r = await logged_in_client.post("/api/accounts", json={"token": "abc"})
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
        # The bypass this route carried until the guard checked both address
        # families: gethostbyname is IPv4-only, so these raised gaierror and
        # were accepted as safe. An IP literal never reaches the resolver, so
        # the offline resolver in conftest cannot flatter these.
        "https://[::1]/chat/api/v4",  # v6 loopback
        "https://[fc00::1]/chat/api/v4",  # v6 unique-local
        "https://[::ffff:169.254.169.254]/metadata",  # v4-mapped cloud metadata
        "https://100.64.0.1/chat/api/v4",  # carrier-grade NAT
    ],
)
async def test_create_account_rejects_ssrf_base_url(logged_in_client, bad_url: str) -> None:
    r = await logged_in_client.post(
        "/api/accounts",
        json={"token": "abcdefghij12345", "base_url": bad_url},
    )
    assert r.status_code == 422, f"{bad_url} should have failed"


async def test_create_account_stores_encrypted_token(
    logged_in_client, session, monkeypatch
) -> None:
    _stub_verify(monkeypatch)
    token = "abcdef-valid-looking-token-12345"
    r = await logged_in_client.post(
        "/api/accounts",
        json={"token": token, "base_url": "https://chat.example.com/api/v4"},
    )
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["id"]
    # Stored as the clean server root - the /api/v4 is stripped.
    assert body["base_url"] == "https://chat.example.com"
    assert body["label"] == "chat.example.com"  # host fallback
    assert body["status"] == "ok"
    assert body["username"] == "rob"

    from sqlalchemy import select

    acc = (
        await session.execute(select(ConnectedAccount).where(ConnectedAccount.id == body["id"]))
    ).scalar_one()
    assert acc.token_encrypted != token.encode()
    assert b"abcdef" not in acc.token_encrypted

    from waggle.config import get_settings

    secret = get_settings().secret_key.get_secret_value()
    assert decrypt_token(acc.token_encrypted, secret) == token


async def test_create_account_stores_server_file_limits(
    logged_in_client, session, monkeypatch
) -> None:
    """The server's own limits land on the account meta at link time."""
    _stub_verify(monkeypatch)
    _stub_client_config(monkeypatch, max_file_size=52428800, enabled=True)
    r = await logged_in_client.post(
        "/api/accounts",
        json={"token": "abcdefghij12345", "base_url": "https://chat.example.com/api/v4"},
    )
    assert r.status_code == 201, r.text

    from sqlalchemy import select

    acc = (
        await session.execute(select(ConnectedAccount).where(ConnectedAccount.id == r.json()["id"]))
    ).scalar_one()
    assert acc.meta["mm_max_file_size"] == 52428800
    assert acc.meta["mm_file_attachments_enabled"] is True


async def test_create_account_server_without_max_file_size(
    logged_in_client, session, monkeypatch
) -> None:
    """A server that does not report MaxFileSize leaves the key off - the uploader
    then falls back to the MM default rather than to a guess of ours."""
    _stub_verify(monkeypatch)
    _stub_client_config(monkeypatch, max_file_size=None, enabled=False)
    r = await logged_in_client.post(
        "/api/accounts",
        json={"token": "abcdefghij12345", "base_url": "https://chat.example.com/api/v4"},
    )
    assert r.status_code == 201, r.text

    from sqlalchemy import select

    acc = (
        await session.execute(select(ConnectedAccount).where(ConnectedAccount.id == r.json()["id"]))
    ).scalar_one()
    assert "mm_max_file_size" not in acc.meta
    assert acc.meta["mm_file_attachments_enabled"] is False


async def test_create_account_survives_client_config_failure(
    logged_in_client, session, monkeypatch
) -> None:
    """The limits probe is best-effort: a server that refuses it is still linkable."""
    from waggle.integrations import mattermost as mm_module

    _stub_verify(monkeypatch)

    async def boom(self):
        raise mm_module.MattermostError("403 forbidden")

    monkeypatch.setattr(mm_module.MattermostClient, "get_client_config", boom)
    r = await logged_in_client.post(
        "/api/accounts",
        json={"token": "abcdefghij15678", "base_url": "https://chat.example.com/api/v4"},
    )
    assert r.status_code == 201, r.text

    from sqlalchemy import select

    acc = (
        await session.execute(select(ConnectedAccount).where(ConnectedAccount.id == r.json()["id"]))
    ).scalar_one()
    assert acc.meta["username"] == "rob"
    assert "mm_max_file_size" not in acc.meta
    assert "mm_file_attachments_enabled" not in acc.meta


async def test_create_account_custom_label(logged_in_client, monkeypatch) -> None:
    _stub_verify(monkeypatch)
    r = await logged_in_client.post(
        "/api/accounts",
        json={
            "token": "abcdefghij12345",
            "base_url": "https://chat.example.com/api/v4",
            "label": "Werk",
        },
    )
    assert r.status_code == 201
    assert r.json()["label"] == "Werk"


async def test_create_account_invalid_token_returns_422(logged_in_client, monkeypatch) -> None:
    from waggle.integrations import mattermost as mm_module
    from waggle.integrations.mattermost import MattermostTokenInvalidError

    async def fake_verify(self):
        raise MattermostTokenInvalidError("bad")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)
    r = await logged_in_client.post("/api/accounts", json={"token": "abcdefghij12345"})
    assert r.status_code == 422


async def test_create_account_unreachable_server_returns_502(logged_in_client, monkeypatch) -> None:
    """An unreachable server is 502, so a caller can tell it from a bad token."""
    from waggle.integrations import mattermost as mm_module

    async def fake_verify(self):
        raise OSError("connection refused")

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)
    r = await logged_in_client.post("/api/accounts", json={"token": "abcdefghij12345"})
    assert r.status_code == 502
    assert "OSError" in r.json()["detail"]
    assert "connection refused" not in r.json()["detail"]


@pytest.mark.parametrize("upstream", [403, 404])
async def test_create_account_upstream_4xx_stays_422(
    logged_in_client, monkeypatch, upstream: int
) -> None:
    """An upstream 4xx is about what we sent - a token without the rights, or a
    URL that is not a Mattermost server - so it is not a gateway failure."""
    import httpx

    from waggle.integrations import mattermost as mm_module

    async def fake_verify(self):
        response = httpx.Response(upstream, request=httpx.Request("GET", "https://x/users/me"))
        raise httpx.HTTPStatusError("nope", request=response.request, response=response)

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)
    r = await logged_in_client.post("/api/accounts", json={"token": "abcdefghij12345"})
    assert r.status_code == 422


async def test_create_account_upstream_5xx_is_502(logged_in_client, monkeypatch) -> None:
    """An upstream 5xx is the server's problem, not the token's."""
    import httpx

    from waggle.integrations import mattermost as mm_module

    async def fake_verify(self):
        response = httpx.Response(503, request=httpx.Request("GET", "https://x/users/me"))
        raise httpx.HTTPStatusError("boom", request=response.request, response=response)

    monkeypatch.setattr(mm_module.MattermostClient, "verify_token", fake_verify)
    r = await logged_in_client.post("/api/accounts", json={"token": "abcdefghij12345"})
    assert r.status_code == 502
    assert "HTTPStatusError" in r.json()["detail"]
    assert "boom" not in r.json()["detail"]  # raw message must NOT leak


async def test_create_duplicate_server_returns_409(logged_in_client, monkeypatch) -> None:
    _stub_verify(monkeypatch)
    payload = {
        "token": "abcdefghij12345",
        "base_url": "https://chat.example.com/api/v4",
    }
    r1 = await logged_in_client.post("/api/accounts", json=payload)
    assert r1.status_code == 201
    r2 = await logged_in_client.post("/api/accounts", json=payload)
    assert r2.status_code == 409


async def test_two_servers_coexist_and_list(logged_in_client, monkeypatch) -> None:
    _stub_verify(monkeypatch)
    a = await logged_in_client.post(
        "/api/accounts",
        json={"token": "abcdefghij12345", "base_url": "https://a.example.com/api/v4"},
    )
    b = await logged_in_client.post(
        "/api/accounts",
        json={"token": "klmnopqrst67890", "base_url": "https://b.example.com/api/v4"},
    )
    assert a.status_code == 201
    assert b.status_code == 201
    r = await logged_in_client.get("/api/accounts")
    accounts = r.json()["accounts"]
    assert len(accounts) == 2
    assert {x["base_url"] for x in accounts} == {
        "https://a.example.com",
        "https://b.example.com",
    }


async def test_update_account_label_only(logged_in_client, monkeypatch) -> None:
    _stub_verify(monkeypatch)
    created = await logged_in_client.post(
        "/api/accounts",
        json={"token": "abcdefghij12345", "base_url": "https://chat.example.com/api/v4"},
    )
    acc_id = created.json()["id"]
    r = await logged_in_client.put(f"/api/accounts/{acc_id}", json={"label": "Mijn server"})
    assert r.status_code == 200
    assert r.json()["label"] == "Mijn server"


async def test_update_account_rejects_a_literal_ipv6_base_url(
    logged_in_client, monkeypatch
) -> None:
    """PUT is the second door into the same guard: an account created against
    a public server must not be movable to a v6 loopback afterwards."""
    _stub_verify(monkeypatch)
    created = await logged_in_client.post(
        "/api/accounts",
        json={"token": "abcdefghij12345", "base_url": "https://chat.example.com/api/v4"},
    )
    acc_id = created.json()["id"]
    r = await logged_in_client.put(f"/api/accounts/{acc_id}", json={"base_url": "https://[::1]/"})
    assert r.status_code == 422


async def test_update_account_replace_token(logged_in_client, session, monkeypatch) -> None:
    _stub_verify(monkeypatch)
    created = await logged_in_client.post(
        "/api/accounts",
        json={"token": "abcdefghij15555", "base_url": "https://chat.example.com/api/v4"},
    )
    acc_id = created.json()["id"]
    r = await logged_in_client.put(f"/api/accounts/{acc_id}", json={"token": "zzzzznewtoken99999"})
    assert r.status_code == 200

    from sqlalchemy import select

    from waggle.config import get_settings

    acc = (
        await session.execute(select(ConnectedAccount).where(ConnectedAccount.id == acc_id))
    ).scalar_one()
    secret = get_settings().secret_key.get_secret_value()
    assert decrypt_token(acc.token_encrypted, secret) == "zzzzznewtoken99999"


async def test_a_new_token_drops_what_was_cached_for_the_old_one(
    logged_in_client, session, monkeypatch
) -> None:
    """The new token may belong to another Mattermost user on the same server."""
    from sqlalchemy import select

    from waggle.services import mm_targets_service

    _stub_verify(monkeypatch)
    created = await logged_in_client.post(
        "/api/accounts",
        json={"token": "abcdefghij15555", "base_url": "https://chat.example.com/api/v4"},
    )
    acc_id = uuid.UUID(created.json()["id"])
    user_id = (
        await session.execute(select(ConnectedAccount.user_id).where(ConnectedAccount.id == acc_id))
    ).scalar_one()
    key = (user_id, acc_id)
    try:
        mm_targets_service._entry(*key).my_id = "the-old-user"

        r = await logged_in_client.put(f"/api/accounts/{acc_id}", json={"label": "Werk"})
        assert r.status_code == 200
        assert key in mm_targets_service._cache

        r = await logged_in_client.put(
            f"/api/accounts/{acc_id}", json={"token": "zzzzznewtoken99999"}
        )
        assert r.status_code == 200
        assert key not in mm_targets_service._cache
    finally:
        mm_targets_service.invalidate(user_id)


async def test_update_account_nothing_to_update_returns_400(logged_in_client, monkeypatch) -> None:
    _stub_verify(monkeypatch)
    created = await logged_in_client.post(
        "/api/accounts",
        json={"token": "abcdefghij15555", "base_url": "https://chat.example.com/api/v4"},
    )
    acc_id = created.json()["id"]
    r = await logged_in_client.put(f"/api/accounts/{acc_id}", json={})
    assert r.status_code == 400


async def test_update_unknown_account_returns_404(logged_in_client) -> None:
    r = await logged_in_client.put(f"/api/accounts/{uuid.uuid4()}", json={"label": "x"})
    assert r.status_code == 404


async def test_delete_account_by_id(logged_in_client, monkeypatch) -> None:
    _stub_verify(monkeypatch)
    created = await logged_in_client.post(
        "/api/accounts",
        json={"token": "abcdefghij15555", "base_url": "https://chat.example.com/api/v4"},
    )
    acc_id = created.json()["id"]
    r = await logged_in_client.delete(f"/api/accounts/{acc_id}")
    assert r.status_code == 200
    assert r.json()["deleted"] is True
    r2 = await logged_in_client.delete(f"/api/accounts/{acc_id}")
    assert r2.json()["deleted"] is False


async def test_delete_account_purges_returned_refs_best_effort(
    logged_in_client, monkeypatch
) -> None:
    """The delete route purges the refs the service returns; a failing purge is
    swallowed so the endpoint still succeeds (P2)."""
    from waggle.api import accounts as accounts_module
    from waggle.services import account_service

    async def fake_delete(session, user_id, account_id):
        return True, ["ref-ok", "ref-boom"]

    monkeypatch.setattr(account_service, "delete_account_by_id", fake_delete)

    purged: list[str] = []

    def fake_delete_ref(ref, user_id):
        if ref == "ref-boom":
            raise OSError("disk gone")
        purged.append(ref)

    monkeypatch.setattr(accounts_module, "delete_ref", fake_delete_ref)

    r = await logged_in_client.delete(f"/api/accounts/{uuid.uuid4()}")
    assert r.status_code == 200
    assert r.json()["deleted"] is True
    assert purged == ["ref-ok"]  # ref-boom raised and was swallowed


async def test_update_account_token_and_label_together(logged_in_client, monkeypatch) -> None:
    _stub_verify(monkeypatch)
    created = await logged_in_client.post(
        "/api/accounts",
        json={"token": "abcdefghij15555", "base_url": "https://chat.example.com/api/v4"},
    )
    acc_id = created.json()["id"]
    r = await logged_in_client.put(
        f"/api/accounts/{acc_id}",
        json={"token": "zzzzznewtoken99999", "label": "Werk"},
    )
    assert r.status_code == 200
    assert r.json()["label"] == "Werk"


async def test_update_account_token_preserves_existing_label(logged_in_client, monkeypatch) -> None:
    _stub_verify(monkeypatch)
    created = await logged_in_client.post(
        "/api/accounts",
        json={
            "token": "abcdefghij15555",
            "base_url": "https://chat.example.com/api/v4",
            "label": "Bestaand",
        },
    )
    acc_id = created.json()["id"]
    # PUT a new token WITHOUT a label - the existing label must survive.
    r = await logged_in_client.put(f"/api/accounts/{acc_id}", json={"token": "zzzzznewtoken99999"})
    assert r.status_code == 200
    assert r.json()["label"] == "Bestaand"


async def test_update_account_token_to_duplicate_server_returns_409(
    logged_in_client, monkeypatch
) -> None:
    _stub_verify(monkeypatch)
    a = await logged_in_client.post(
        "/api/accounts",
        json={"token": "abcdefghij15555", "base_url": "https://a.example.com/api/v4"},
    )
    b = await logged_in_client.post(
        "/api/accounts",
        json={"token": "klmnopqrst67890", "base_url": "https://b.example.com/api/v4"},
    )
    assert a.status_code == 201
    b_id = b.json()["id"]
    # Move B onto A's server while replacing its token -> unique-key clash.
    r = await logged_in_client.put(
        f"/api/accounts/{b_id}",
        json={"token": "zzzzznewtoken99999", "base_url": "https://a.example.com/api/v4"},
    )
    assert r.status_code == 409
