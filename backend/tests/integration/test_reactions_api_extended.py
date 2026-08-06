"""Extra coverage for waggle.api.reactions.

Existing test_reactions_api.py covers the happy-paths plus the auth and
emoji-name validation branches. Remaining branches:

- _load_mm_card_or_404: card_id not found (404) and card.source != mattermost (400)
- WAGGLE_DRY_RUN=1 -> 503 on both POST and DELETE (lines 71, 105)
- add_reaction wraps MattermostTokenInvalidError in 401 (lines 84-85)
- remove_reaction wraps MattermostTokenInvalidError in 401 (lines 118-119)
"""

from __future__ import annotations

import uuid
from unittest.mock import AsyncMock

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import MattermostTokenInvalidError, MMUser
from waggle.models import Card, ConnectedAccount


async def _seed_card(
    session, user_id: str, *, source: str = "mattermost", account_id: str | None = None
) -> Card:
    c = Card(
        user_id=user_id,
        account_id=account_id,
        source=source,
        source_id="p-1",
        track="inbox",
        position=100,
        source_data={"channel_id": "chan-1"},
    )
    session.add(c)
    await session.commit()
    await session.refresh(c)
    return c


async def _seed_mm_account(session, user_id: str) -> ConnectedAccount:
    secret = get_settings().secret_key.get_secret_value()
    acct = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example.org/api/v4",
        status="ok",
        token_encrypted=encrypt_token("test-token", secret),
        meta={"user_id": "me-user"},
    )
    session.add(acct)
    await session.commit()
    return acct


def _mock_thread(post_ids: list[str]) -> dict:
    return {
        "order": post_ids,
        "posts": {
            pid: {"id": pid, "root_id": post_ids[0] if pid != post_ids[0] else ""}
            for pid in post_ids
        },
    }


# ---------------------------------------------------------------------------
# _load_mm_card_or_404 branches (lines 49, 51)
# ---------------------------------------------------------------------------


async def test_add_reaction_returns_404_when_card_missing(
    logged_in_client, session, user_id
) -> None:
    await _seed_mm_account(session, user_id)
    r = await logged_in_client.post(
        f"/api/cards/{uuid.uuid4()}/reactions/p-2",
        json={"emoji": "thumbsup"},
    )
    assert r.status_code == 404
    assert r.json()["detail"] == "card not found"


async def test_add_reaction_returns_400_when_card_not_mattermost(
    logged_in_client, session, user_id
) -> None:
    """A card with source != "mattermost" cannot have reactions (line 51)."""
    await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, source="legacy")
    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reactions/p-2",
        json={"emoji": "thumbsup"},
    )
    assert r.status_code == 400
    assert "Mattermost" in r.json()["detail"]


async def test_remove_reaction_returns_404_when_card_missing(
    logged_in_client, session, user_id
) -> None:
    await _seed_mm_account(session, user_id)
    r = await logged_in_client.delete(f"/api/cards/{uuid.uuid4()}/reactions/p-2/thumbsup")
    assert r.status_code == 404


async def test_remove_reaction_returns_400_when_card_not_mattermost(
    logged_in_client, session, user_id
) -> None:
    await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, source="legacy")
    r = await logged_in_client.delete(f"/api/cards/{card.id}/reactions/p-2/thumbsup")
    assert r.status_code == 400


# ---------------------------------------------------------------------------
# Dry-run mode (lines 71, 105)
# ---------------------------------------------------------------------------


async def test_add_reaction_in_dry_run_mode_returns_503(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """WAGGLE_DRY_RUN=1 short-circuits writes with 503 (line 71)."""
    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    try:
        acct = await _seed_mm_account(session, user_id)
        card = await _seed_card(session, user_id, account_id=acct.id)
        r = await logged_in_client.post(
            f"/api/cards/{card.id}/reactions/p-2",
            json={"emoji": "thumbsup"},
        )
        assert r.status_code == 503
        assert "read-only" in r.json()["detail"]
        assert "WAGGLE_DRY_RUN" in r.json()["detail"]
    finally:
        monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
        get_settings.cache_clear()


async def test_remove_reaction_in_dry_run_mode_returns_503(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    """WAGGLE_DRY_RUN=1 short-circuits removes with 503 (line 105)."""
    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()
    try:
        acct = await _seed_mm_account(session, user_id)
        card = await _seed_card(session, user_id, account_id=acct.id)
        r = await logged_in_client.delete(f"/api/cards/{card.id}/reactions/p-2/thumbsup")
        assert r.status_code == 503
    finally:
        monkeypatch.setenv("WAGGLE_DRY_RUN", "0")
        get_settings.cache_clear()


# ---------------------------------------------------------------------------
# Token-invalid wrapping (lines 84-85, 118-119)
# ---------------------------------------------------------------------------


async def test_add_reaction_wraps_token_invalid_in_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)

    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.get_thread",
        AsyncMock(return_value=_mock_thread(["p-1", "p-2"])),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id="me-user", username="me", display_name="Me")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.add_reaction",
        AsyncMock(side_effect=MattermostTokenInvalidError("nope")),
        raising=True,
    )

    r = await logged_in_client.post(
        f"/api/cards/{card.id}/reactions/p-2",
        json={"emoji": "thumbsup"},
    )
    assert r.status_code == 401
    assert "Mattermost token invalid" in r.json()["detail"]


async def test_remove_reaction_wraps_token_invalid_in_401(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    card = await _seed_card(session, user_id, account_id=acct.id)

    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.get_thread",
        AsyncMock(return_value=_mock_thread(["p-1", "p-2"])),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.verify_token",
        AsyncMock(return_value=MMUser(id="me-user", username="me", display_name="Me")),
        raising=True,
    )
    monkeypatch.setattr(
        "waggle.api.reactions.MattermostClient.remove_reaction",
        AsyncMock(side_effect=MattermostTokenInvalidError("nope")),
        raising=True,
    )

    r = await logged_in_client.delete(f"/api/cards/{card.id}/reactions/p-2/thumbsup")
    assert r.status_code == 401
