"""Security audit tests - 2026-05-08.

Covers findings from the systematic security review of the multi-tenant +
OIDC work. Each test group targets a specific vulnerability that was fixed.

Findings addressed here:
  H1 - reactions endpoints fetched cards without ownership check
  H2 - /api/mm/thread/{card_id} fetched cards without ownership check
  H3 - /api/cards/{card_id}/files (upload) fetched cards without ownership check
  H4 - /api/cards/{card_id}/reply fetched cards without ownership check
  H5 - require_user_problem (/api/me/*) did not verify oidc_session.user_id
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest

# ---------------------------------------------------------------------------
# Shared test-data helpers
# ---------------------------------------------------------------------------


async def _make_user_with_session(session, *, oidc_sub: str, email: str):
    """Create a User + OidcSession pair; return (user, oidc_session)."""
    from waggle.config import get_settings
    from waggle.crypto import encrypt_oidc_token
    from waggle.models import OidcSession, User
    from waggle.models.base import utcnow

    settings = get_settings()
    secret = settings.secret_key.get_secret_value()

    user = User(
        oidc_sub=oidc_sub,
        email=email,
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()

    oidc_session = OidcSession(
        user_id=user.id,
        refresh_token_encrypted=encrypt_oidc_token("refresh", secret),
        access_token_encrypted=encrypt_oidc_token("access", secret),
        id_token_encrypted=encrypt_oidc_token("id", secret),
        expires_at=datetime.now(UTC) + timedelta(hours=1),
    )
    session.add(oidc_session)
    await session.flush()
    return user, oidc_session


def _signed_cookie(user, oidc_session) -> str:
    from waggle.auth import sign_session
    from waggle.config import get_settings

    settings = get_settings()
    return sign_session(
        settings.secret_key.get_secret_value(),
        {"user_id": str(user.id), "oidc_session_id": str(oidc_session.id)},
    )


async def _make_mm_card(
    session, user_id: str, *, source_id: str = "post-x", account_id: str | None = None
) -> object:
    """Seed a Mattermost card owned by user_id."""
    from waggle.models import Card
    from waggle.models.base import utcnow

    card = Card(
        user_id=user_id,
        account_id=account_id,
        source="mattermost",
        source_id=source_id,
        track="inbox",
        position=100,
        source_data={
            "post_id": source_id,
            "channel_id": "chan-1",
            "channel_name": "dev",
            "team_name": "team",
            "permalink": f"https://mm.example/team/pl/{source_id}",
            "message": "hello",
            "posted_at": "2025-01-01T10:00:00+00:00",
            "attachments": [],
        },
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    session.add(card)
    await session.flush()
    return card


async def _make_mm_account(session, user_id: str, *, base_url: str = "https://mm.example/api/v4"):
    """Seed a Mattermost connected account for user_id."""
    from waggle.config import get_settings
    from waggle.crypto import encrypt_token
    from waggle.models import ConnectedAccount

    secret = get_settings().secret_key.get_secret_value()
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=base_url,
        token_encrypted=encrypt_token("test-token", secret),
        meta={"user_id": "mm-uid"},
        status="ok",
    )
    session.add(account)
    await session.flush()
    return account


# ---------------------------------------------------------------------------
# H1 - Reactions: cross-user card access
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_add_reaction_on_other_users_card_returns_404(client, session) -> None:
    """POST /api/cards/{card_id}/reactions/{post_id} must 404 for cards the user does not own.

    H1 fix: _load_mm_card_or_404 now checks card.user_id == user.id.
    """
    sam, sam_oidc = await _make_user_with_session(
        session, oidc_sub="audit-sam-h1", email="sam@h1.test"
    )
    noor, _ = await _make_user_with_session(session, oidc_sub="audit-noor-h1", email="noor@h1.test")
    noor_card = await _make_mm_card(session, noor.id, source_id="noor-h1-post")
    await _make_mm_account(session, sam.id)
    await session.commit()

    client.cookies.set("waggle_session", _signed_cookie(sam, sam_oidc))
    r = await client.post(
        f"/api/cards/{noor_card.id}/reactions/noor-h1-post",
        json={"emoji": "thumbsup"},
    )
    assert r.status_code == 404, f"expected 404, got {r.status_code}: {r.text}"
    client.cookies.clear()


@pytest.mark.asyncio
async def test_remove_reaction_on_other_users_card_returns_404(client, session) -> None:
    """DELETE /api/cards/{card_id}/reactions/{post_id}/{emoji} must 404 for foreign cards.

    H1 fix: _load_mm_card_or_404 now checks card.user_id == user.id.
    """
    sam, sam_oidc = await _make_user_with_session(
        session, oidc_sub="audit-sam-h1b", email="sam@h1b.test"
    )
    noor, _ = await _make_user_with_session(
        session, oidc_sub="audit-noor-h1b", email="noor@h1b.test"
    )
    noor_card = await _make_mm_card(session, noor.id, source_id="noor-h1b-post")
    await _make_mm_account(session, sam.id)
    await session.commit()

    client.cookies.set("waggle_session", _signed_cookie(sam, sam_oidc))
    r = await client.delete(f"/api/cards/{noor_card.id}/reactions/noor-h1b-post/thumbsup")
    assert r.status_code == 404, f"expected 404, got {r.status_code}: {r.text}"
    client.cookies.clear()


# ---------------------------------------------------------------------------
# H2 - mm_thread: cross-user card access
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_get_mm_thread_for_other_users_card_returns_404(client, session) -> None:
    """GET /api/mm/thread/{card_id} must 404 when the card belongs to another user.

    H2 fix: mm_thread endpoint now checks card.user_id == user.id.
    """
    sam, sam_oidc = await _make_user_with_session(
        session, oidc_sub="audit-sam-h2", email="sam@h2.test"
    )
    noor, _ = await _make_user_with_session(session, oidc_sub="audit-noor-h2", email="noor@h2.test")
    noor_card = await _make_mm_card(session, noor.id, source_id="noor-h2-post")
    await _make_mm_account(session, sam.id)
    await session.commit()

    client.cookies.set("waggle_session", _signed_cookie(sam, sam_oidc))
    r = await client.get(f"/api/mm/thread/{noor_card.id}")
    assert r.status_code == 404, f"expected 404, got {r.status_code}: {r.text}"
    client.cookies.clear()


# ---------------------------------------------------------------------------
# H3 - upload_reply_file: cross-user card access
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_upload_file_to_other_users_card_returns_404(client, session) -> None:
    """POST /api/cards/{card_id}/files must 404 when card belongs to another user.

    H3 fix: upload_reply_file now checks card.user_id == user.id.
    """
    sam, sam_oidc = await _make_user_with_session(
        session, oidc_sub="audit-sam-h3", email="sam@h3.test"
    )
    noor, _ = await _make_user_with_session(session, oidc_sub="audit-noor-h3", email="noor@h3.test")
    noor_card = await _make_mm_card(session, noor.id, source_id="noor-h3-post")
    await _make_mm_account(session, sam.id)
    await session.commit()

    client.cookies.set("waggle_session", _signed_cookie(sam, sam_oidc))
    r = await client.post(
        f"/api/cards/{noor_card.id}/files",
        files={"file": ("test.txt", b"hello", "text/plain")},
    )
    assert r.status_code == 404, f"expected 404, got {r.status_code}: {r.text}"
    client.cookies.clear()


# ---------------------------------------------------------------------------
# H4 - create_reply: cross-user card access
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_reply_on_other_users_card_returns_404(client, session) -> None:
    """POST /api/cards/{card_id}/reply must 404 when card belongs to another user.

    H4 fix: create_reply now checks card.user_id == user.id.
    """
    sam, sam_oidc = await _make_user_with_session(
        session, oidc_sub="audit-sam-h4", email="sam@h4.test"
    )
    noor, _ = await _make_user_with_session(session, oidc_sub="audit-noor-h4", email="noor@h4.test")
    noor_card = await _make_mm_card(session, noor.id, source_id="noor-h4-post")
    await _make_mm_account(session, sam.id)
    await session.commit()

    client.cookies.set("waggle_session", _signed_cookie(sam, sam_oidc))
    r = await client.post(
        f"/api/cards/{noor_card.id}/reply",
        json={"message": "injected reply"},
    )
    assert r.status_code == 404, f"expected 404, got {r.status_code}: {r.text}"
    client.cookies.clear()


# ---------------------------------------------------------------------------
# H5 - require_user_problem: oidc_session ownership not verified
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_me_export_rejects_mismatched_oidc_session(client, session) -> None:
    """POST /api/me/export must reject a cookie with a mismatched oidc_session_id.

    H5 fix: require_user_problem now verifies oidc_session.user_id == user_id,
    mirroring the check already present in deps.require_user.
    A forger who holds any valid cookie could previously swap in another
    user's oidc_session_id to reach the /api/me/* endpoints.
    """
    sam, _sam_oidc = await _make_user_with_session(
        session, oidc_sub="audit-sam-h5", email="sam@h5.test"
    )
    _noor, noor_oidc = await _make_user_with_session(
        session, oidc_sub="audit-noor-h5", email="noor@h5.test"
    )
    await session.commit()

    # Craft a cookie: sam's user_id paired with noor's oidc_session_id.
    from waggle.auth import sign_session
    from waggle.config import get_settings

    settings = get_settings()
    forged = sign_session(
        settings.secret_key.get_secret_value(),
        {"user_id": str(sam.id), "oidc_session_id": str(noor_oidc.id)},  # sam's id + noor's session
    )
    client.cookies.set("waggle_session", forged)
    r = await client.post("/api/me/export", json={"encrypt": False})
    assert (
        r.status_code == 401
    ), f"expected 401 for mismatched oidc_session_id in me route, got {r.status_code}: {r.text}"
    client.cookies.clear()


@pytest.mark.asyncio
async def test_me_accept_terms_rejects_missing_oidc_session(client, session) -> None:
    """POST /api/me/accept-terms must reject a cookie that has no oidc_session_id.

    H5 fix: require_user_problem now requires oidc_session_id in the payload.
    """
    sam, _ = await _make_user_with_session(session, oidc_sub="audit-sam-h5b", email="sam@h5b.test")
    await session.commit()

    # Old-style cookie: only user_id, no oidc_session_id.
    from waggle.auth import sign_session
    from waggle.config import get_settings

    settings = get_settings()
    old_style = sign_session(
        settings.secret_key.get_secret_value(),
        {"user_id": str(sam.id)},  # missing oidc_session_id
    )
    client.cookies.set("waggle_session", old_style)
    r = await client.post("/api/me/accept-terms", json={"version": 1})
    assert r.status_code == 401, (
        f"expected 401 for cookie without oidc_session_id in me route, "
        f"got {r.status_code}: {r.text}"
    )
    client.cookies.clear()


# ---------------------------------------------------------------------------
# Regression: verify valid users still work after ownership fixes
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_owner_can_get_mm_thread(client, session) -> None:
    """GET /api/mm/thread/{card_id} returns data for the card's own user.

    Regression guard: ownership check must not block the legitimate owner.
    """
    from unittest.mock import AsyncMock

    sam, sam_oidc = await _make_user_with_session(
        session, oidc_sub="audit-sam-h2-ok", email="sam@h2ok.test"
    )
    sam_account = await _make_mm_account(session, sam.id)
    card = await _make_mm_card(session, sam.id, source_id="sam-ok-post", account_id=sam_account.id)
    await session.commit()

    mock_thread = {
        "order": ["sam-ok-post"],
        "posts": {
            "sam-ok-post": {
                "id": "sam-ok-post",
                "root_id": "",
                "user_id": "mm-uid",
                "message": "hello",
                "create_at": 1_700_000_000_000,
                "update_at": 1_700_000_000_000,
                "metadata": {},
            }
        },
    }
    mock_me = AsyncMock()
    mock_me.id = "mm-uid"
    mock_me.username = "sam_mm"

    client.cookies.set("waggle_session", _signed_cookie(sam, sam_oidc))
    # Per-card MM client is built via deps.build_mm_client from the canonical
    # MattermostClient class; patch its methods at the source module.
    with (
        patch(
            "waggle.integrations.mattermost.MattermostClient.get_thread",
            new_callable=lambda: lambda self, *a, **kw: _async_return(mock_thread),
        ),
        patch(
            "waggle.integrations.mattermost.MattermostClient.verify_token",
            new_callable=lambda: lambda self, *a, **kw: _async_return(mock_me),
        ),
        patch(
            "waggle.integrations.mattermost.MattermostClient.get_users_by_ids",
            new_callable=lambda: lambda self, *a, **kw: _async_return({}),
        ),
    ):
        r = await client.get(f"/api/mm/thread/{card.id}")
    assert r.status_code == 200, f"expected 200 for owner, got {r.status_code}: {r.text}"
    client.cookies.clear()


def _async_return(value):
    """Return an awaitable coroutine that yields value."""

    async def _inner(*args, **kwargs):
        return value

    return _inner()
