"""Extra coverage for waggle.api.me.

The existing me_export / me_import / terms_gate tests focus on happy
paths. Here we cover the auth-failure branches in require_session_problem
and require_user_problem, the import content-length edge case, and the
terms-not-accepted path of require_terms_accepted (which lives in me.py
as a dead alias of deps.require_terms_accepted but is still part of the
public module surface and shows up in coverage).
"""

from __future__ import annotations

import time
import uuid

import pytest

from waggle.api.me import (
    require_terms_accepted,
    require_user_problem,
)
from waggle.api.problems import Problem
from waggle.auth import sign_session
from waggle.config import DEV_SYNTHETIC_OIDC_SUB, get_settings
from waggle.models import User
from waggle.models.base import utcnow

# ---------------------------------------------------------------------------
# require_session_problem auth branches
# ---------------------------------------------------------------------------


async def test_export_with_no_cookie_returns_problem_json_401(client) -> None:
    r = await client.post("/api/me/export", json={"encrypt": False})
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.json()["type"].endswith("/authentication-required")


async def test_export_with_garbage_cookie_returns_problem_json_401(client) -> None:
    """Garbage cookie -> InvalidSessionError -> Problem 401 (lines 42-43)."""
    client.cookies.set("waggle_session", "this-is-not-a-signed-cookie")
    r = await client.post("/api/me/export", json={"encrypt": False})
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.json()["type"].endswith("/authentication-required")


async def test_export_with_expired_cookie_returns_problem_json_401(client, monkeypatch) -> None:
    """Expired session -> ExpiredSessionError -> Problem 401 (lines 42-43)."""
    settings = get_settings()
    # Sign a cookie with a far-past timestamp so verify_session raises ExpiredSessionError.
    # Easiest path: monkeypatch time.time during signing so it pretends to be from 2010.
    real_time = time.time

    def _past_time() -> float:
        return 1_000_000.0  # year 1970-ish

    monkeypatch.setattr(time, "time", _past_time)
    token = sign_session(settings.secret_key.get_secret_value(), {"sub": "waggle-user"})
    monkeypatch.setattr(time, "time", real_time)

    client.cookies.set("waggle_session", token)
    r = await client.post("/api/me/export", json={"encrypt": False})
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")


# ---------------------------------------------------------------------------
# require_user_problem branches: legacy synthetic, missing user_id, ...
# ---------------------------------------------------------------------------


async def test_legacy_cookie_rejected_when_dev_synthetic_off(
    client, monkeypatch, session, user_id
) -> None:
    """When WAGGLE_DEV_SYNTHETIC_AUTH=0 the legacy cookie shape is rejected (line 62)."""
    settings = get_settings()
    token = sign_session(settings.secret_key.get_secret_value(), {"sub": "waggle-user"})

    # Force the dependency to see dev_synthetic_auth=False without rebuilding the app.
    monkeypatch.setattr(settings, "dev_synthetic_auth", False, raising=True)
    client.cookies.set("waggle_session", token)
    r = await client.post("/api/me/export", json={"encrypt": False})
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")


async def test_legacy_cookie_with_missing_synthetic_user_returns_401(client, session) -> None:
    """Synthetic dev-user absent from DB -> Problem 401 (lines 68-70).

    We delete the synthetic User row first so require_user_problem cannot
    find it.
    """
    from sqlalchemy import select

    user = (
        await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one_or_none()
    if user is not None:
        await session.delete(user)
        await session.commit()

    settings = get_settings()
    token = sign_session(settings.secret_key.get_secret_value(), {"sub": "waggle-user"})
    client.cookies.set("waggle_session", token)

    r = await client.post("/api/me/export", json={"encrypt": False})
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")


async def test_oidc_cookie_without_user_id_returns_401(client) -> None:
    """OIDC payload missing the user_id field -> Problem 401 (line 74)."""
    settings = get_settings()
    # Empty payload (no `sub`, no `user_id`) - hits the "user_id falsy" branch.
    token = sign_session(settings.secret_key.get_secret_value(), {})
    client.cookies.set("waggle_session", token)

    r = await client.post("/api/me/export", json={"encrypt": False})
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")


async def test_oidc_cookie_with_unknown_user_id_returns_401(client) -> None:
    """OIDC payload with user_id that does not exist -> Problem 401 (lines 77-79)."""
    settings = get_settings()
    token = sign_session(
        settings.secret_key.get_secret_value(),
        {"user_id": "00000000-0000-0000-0000-deadbeefcafe", "oidc_session_id": str(uuid.uuid4())},
    )
    client.cookies.set("waggle_session", token)

    r = await client.post("/api/me/export", json={"encrypt": False})
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")


# ---------------------------------------------------------------------------
# Import content-length edge case
# ---------------------------------------------------------------------------


async def test_import_without_content_length_header_proceeds_to_body_read(
    logged_in_client,
) -> None:
    """No Content-Length header -> the `if cl is not None` branch is False (line 164->171).

    httpx adds Content-Length automatically; pass content as an iterator so it
    falls back to Transfer-Encoding: chunked instead.
    """

    async def _gen():
        yield (
            b'{"mode":"merge","bundle":{"format_version":1,'
            b'"exported_at":"2026-01-01T00:00:00+00:00",'
            b'"data":{"cards":[],"settings":{}}}}'
        )

    r = await logged_in_client.post(
        "/api/me/import",
        content=_gen(),
        headers={"Content-Type": "application/json"},
    )
    assert r.status_code != 413


async def test_import_post_read_body_exceeds_max_returns_413(logged_in_client, monkeypatch) -> None:
    """Post-read length check (line 172-173): if the streamed body actually
    exceeds MAX_IMPORT_BYTES we get a 413 even when Content-Length was absent.

    We monkeypatch MAX_IMPORT_BYTES down to 100 bytes so the test stays fast.
    """
    from waggle.api import me as me_module

    monkeypatch.setattr(me_module, "MAX_IMPORT_BYTES", 100, raising=True)

    payload = b"x" * 5000  # well over the patched 100-byte limit

    async def _gen():
        yield payload

    r = await logged_in_client.post(
        "/api/me/import",
        content=_gen(),
        headers={"Content-Type": "application/json"},
    )
    assert r.status_code == 413
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.json()["type"].endswith("/payload-too-large")


async def test_import_with_garbage_content_length_header_is_tolerated(
    logged_in_client,
) -> None:
    """A non-numeric Content-Length must hit the `except ValueError: pass`
    branch (line 169) and proceed to read the body."""
    # Bare body still small enough to pass the post-read check, so the
    # endpoint goes on to validate the bundle and either 200 or 400 - both
    # outcomes prove the ValueError branch was taken instead of 413.
    r = await logged_in_client.post(
        "/api/me/import",
        headers={"Content-Length": "not-a-number"},
        json={
            "mode": "merge",
            "bundle": {
                "format_version": 1,
                "exported_at": "2026-01-01T00:00:00+00:00",
                "data": {"cards": [], "settings": {}},
            },
        },
    )
    assert r.status_code != 413


# ---------------------------------------------------------------------------
# Direct unit tests for require_terms_accepted (lines 227-234)
#
# This function is a leftover dead alias of deps.require_terms_accepted - no
# route binds it. We invoke it directly to exercise both branches.
# ---------------------------------------------------------------------------


async def test_require_terms_accepted_returns_user_when_accepted(session) -> None:
    user = User(
        oidc_sub="me-tg-1",
        email="me-tg-1@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()
    out = await require_terms_accepted(user=user)
    assert out is user


async def test_require_terms_accepted_raises_when_not_accepted(session) -> None:
    user = User(
        oidc_sub="me-tg-2",
        email="me-tg-2@example.com",
        terms_accepted_at=None,
        terms_version=None,
    )
    session.add(user)
    await session.flush()
    with pytest.raises(Problem) as exc_info:
        await require_terms_accepted(user=user)
    p = exc_info.value
    assert p.status_code == 403
    assert p.type.endswith("/terms-not-accepted")


# ---------------------------------------------------------------------------
# Direct unit test of require_user_problem to also exercise its branches
# from a non-route entry point - guards against future slowapi/coverage
# tracing regressions.
# ---------------------------------------------------------------------------


async def test_require_user_problem_returns_user_for_known_oidc_payload(session) -> None:
    from datetime import UTC, datetime, timedelta

    from waggle.crypto import encrypt_oidc_token
    from waggle.models import OidcSession

    user = User(
        oidc_sub="ext-1",
        email="ext-1@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(user)
    await session.flush()

    secret_key = get_settings().secret_key.get_secret_value()
    oidc_session = OidcSession(
        user_id=user.id,
        refresh_token_encrypted=encrypt_oidc_token("rt", secret_key),
        access_token_encrypted=encrypt_oidc_token("at", secret_key),
        id_token_encrypted=encrypt_oidc_token("it", secret_key),
        expires_at=datetime.now(UTC) + timedelta(hours=1),
    )
    session.add(oidc_session)
    await session.flush()

    out = await require_user_problem(
        session=session,
        _session_payload={"user_id": str(user.id), "oidc_session_id": str(oidc_session.id)},
        settings=get_settings(),
    )
    assert out.id == user.id


async def test_require_user_problem_returns_synthetic_user(session, user_id) -> None:
    """Synthetic legacy cookie path -> looks up user by oidc_sub (lines 65-70)."""
    out = await require_user_problem(
        session=session,
        _session_payload={"sub": "waggle-user"},
        settings=get_settings(),
    )
    assert out.id == user_id
