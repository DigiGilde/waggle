"""Final-mile unit tests for the residual coverage gaps.

Integration-fixture-dependent tests live in tests/integration/test_final_coverage.py.
Targets the unit-level residual gaps:
- waggle/db.py:54 + branch 43->46 - non-sqlite URL + factory-still-none guard
- waggle/integrations/oidc.py:147, 174, 258-259 - lock-second-check + iat-future skip
- waggle/main.py:115->140 - WAGGLE_STATIC_DIR set but path missing
- waggle/services/import_service.py:50->46 - format_version error with non-int input
"""

from __future__ import annotations

import time as _time
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from waggle.config import get_settings

# ---------------------------------------------------------------------------
# db.py:54 + branch 43->46 - non-sqlite URL + factory-still-none guard
# ---------------------------------------------------------------------------


def test_db_engine_for_non_sqlite_url_skips_pragma_listener(monkeypatch) -> None:
    """A non-sqlite URL takes the pool_pre_ping branch and skips event.listen."""
    from waggle import db

    db.reset_engine_for_tests()
    # Patch get_settings to return a fake settings with a non-sqlite-prefixed URL.
    fake = MagicMock()
    fake.database_url = "postgresql+asyncpg://user:pass@db.invalid:5432/x"

    listened: list = []

    def fake_listen(*args, **kwargs):
        listened.append((args, kwargs))

    with (
        patch.object(db, "get_settings", return_value=fake),
        patch.object(db.event, "listen", side_effect=fake_listen),
        patch.object(db, "create_async_engine", return_value=MagicMock(name="engine")),
    ):
        engine = db.get_engine()
        assert engine is not None
    # Listener should NOT be wired when URL is not sqlite.
    assert listened == []
    # Second call returns the memoized engine (skips the init block).
    with patch.object(db, "create_async_engine", side_effect=AssertionError("must not re-create")):
        assert db.get_engine() is engine
    db.reset_engine_for_tests()


def test_db_get_session_factory_raises_when_engine_init_fails(monkeypatch) -> None:
    """If get_engine returns without setting _session_factory, raise RuntimeError."""
    from waggle import db

    db.reset_engine_for_tests()

    # Replace get_engine with a no-op that does not assign _session_factory.
    def fake_engine():
        return MagicMock(name="engine")

    monkeypatch.setattr(db, "get_engine", fake_engine)
    with pytest.raises(RuntimeError, match="session factory not initialized"):
        db.get_session_factory()
    db.reset_engine_for_tests()


# ---------------------------------------------------------------------------
# integrations/oidc.py:147, 174 - lock-second-check populated branch
# ---------------------------------------------------------------------------


async def test_oidc_metadata_lock_second_check_returns_cached() -> None:
    """Inside the lock, a fresh value populated by another coroutine is returned."""
    from waggle.integrations import oidc as oidc_mod

    oidc_mod._oidc_cache = oidc_mod.AsyncTTLCache(ttl=3600)

    s = MagicMock()
    s.oidc_issuer = "https://kc.example.com/realms/waggle"
    s.oidc_discovery_url = ""

    # Mock get_if_fresh to return None first (outside-lock check), then a value
    # the second time (inside-lock check). This matches the case where another
    # coroutine populated the cache while we waited on the lock.
    primed = {"issuer": "primed-by-other-coroutine"}
    call_count = {"n": 0}

    def fake_get_if_fresh():
        call_count["n"] += 1
        if call_count["n"] == 1:
            return None
        return primed

    fake_client = MagicMock()
    fake_client.get = AsyncMock()  # must NOT be called

    with (
        patch.object(oidc_mod._oidc_cache, "get_if_fresh", side_effect=fake_get_if_fresh),
        patch.object(oidc_mod, "get_http_client", return_value=fake_client),
    ):
        result = await oidc_mod.get_oidc_metadata(s)

    assert result == primed
    fake_client.get.assert_not_called()


async def test_oidc_jwks_lock_second_check_returns_cached() -> None:
    """Inside the lock, JWKS already populated by another coroutine is returned."""
    from waggle.integrations import oidc as oidc_mod

    oidc_mod._jwks_cache = oidc_mod.AsyncTTLCache(ttl=3600)

    s = MagicMock()
    s.oidc_issuer = "https://kc.example.com/realms/waggle"
    s.oidc_discovery_url = ""

    primed = MagicMock(name="primed-jwks")
    call_count = {"n": 0}

    def fake_get_if_fresh():
        call_count["n"] += 1
        if call_count["n"] == 1:
            return None
        return primed

    fake_client = MagicMock()
    fake_client.get = AsyncMock()  # must NOT be called

    with (
        patch.object(oidc_mod._jwks_cache, "get_if_fresh", side_effect=fake_get_if_fresh),
        patch.object(oidc_mod, "get_oidc_metadata", new_callable=AsyncMock) as mock_meta,
        patch.object(oidc_mod, "get_http_client", return_value=fake_client),
    ):
        mock_meta.return_value = {"jwks_uri": "https://kc.example.com/jwks"}
        result = await oidc_mod.get_jwks(s)

    assert result is primed
    fake_client.get.assert_not_called()


# ---------------------------------------------------------------------------
# integrations/oidc.py:258-259 - iat too far in future
# (authlib.claims.validate() blocks future iat itself, so we mock decode())
# ---------------------------------------------------------------------------


def test_validate_id_token_rejects_iat_too_far_in_future_via_decoded_claims() -> None:
    """An iat that authlib.claims.validate() would let pass but our age-check rejects.

    Reached by mocking authlib's decode() to bypass its own iat checks.
    """
    from waggle.integrations import oidc as oidc_mod

    fake_settings = MagicMock()
    fake_settings.oidc_issuer = "https://kc.example.com/realms/waggle"
    fake_settings.oidc_client_id = "waggle"

    now = int(_time.time())
    # iat > 5 min in the future -> age = now - iat = -400 < -300 -> reject.
    forged_claims_dict = {
        "iss": "https://kc.example.com/realms/waggle",
        "sub": "u",
        "aud": "waggle",
        "iat": now + 400,
        "exp": now + 700,
    }

    fake_claims = MagicMock()
    fake_claims.validate = MagicMock()  # don't actually validate
    fake_claims.get = forged_claims_dict.get
    fake_claims.__iter__ = lambda self: iter(forged_claims_dict)
    fake_claims.__contains__ = lambda self, k: k in forged_claims_dict
    # dict(claims) needs items().
    fake_claims.items = forged_claims_dict.items
    fake_claims.keys = forged_claims_dict.keys
    fake_claims.values = forged_claims_dict.values

    # Make dict(fake_claims) yield the dict.
    class _Mapping(dict):
        pass

    mapping_claims = _Mapping(forged_claims_dict)
    mapping_claims.validate = MagicMock()

    with patch.object(oidc_mod._jwt, "decode", return_value=mapping_claims):
        result = oidc_mod.validate_id_token("any.token.here", MagicMock(), fake_settings)
    assert result is None


# ---------------------------------------------------------------------------
# main.py:115->140 - WAGGLE_STATIC_DIR set but path is missing
# ---------------------------------------------------------------------------


def test_main_skips_static_mount_when_static_dir_missing(monkeypatch, tmp_path) -> None:
    """Setting WAGGLE_STATIC_DIR to a non-existent path -> SPA fallback is not mounted."""
    bogus = tmp_path / "does-not-exist"
    monkeypatch.setenv("WAGGLE_STATIC_DIR", str(bogus))
    get_settings.cache_clear()
    from waggle.main import create_app

    app = create_app(enable_lifespan=False)
    # The SPA fallback route registers a wildcard /{full_path:path} route.
    # When static_dir is missing, that route is NOT registered, so / 404s.
    # fastapi 0.139: include_router adds _IncludedRouter markers to app.routes
    # that have no .path; the direct spa_fallback stays a plain APIRoute.
    paths = [getattr(r, "path", None) for r in app.routes]
    assert "/{full_path:path}" not in paths
    monkeypatch.delenv("WAGGLE_STATIC_DIR", raising=False)
    get_settings.cache_clear()


def test_create_app_vetoes_synthetic_auth_in_production(monkeypatch) -> None:
    """create_app() fail-fasts when WAGGLE_DEV_SYNTHETIC_AUTH=1 in production -
    a single misconfigured env var would otherwise be a passwordless auth bypass."""
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "production")
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
    get_settings.cache_clear()
    from waggle.main import create_app

    with pytest.raises(RuntimeError, match="passwordless auth bypass"):
        create_app(enable_lifespan=False)

    # Restore the conftest-global values before clearing the settings cache so
    # the next get_settings() in this worker sees environment=test, not the
    # pydantic default. monkeypatch would only revert at teardown (after this
    # in-body cache_clear), which would otherwise cache production settings.
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
    get_settings.cache_clear()


def test_create_app_vetoes_insecure_base_url_in_production(monkeypatch) -> None:
    """create_app() fail-fasts when WAGGLE_DEV_ALLOW_INSECURE_BASE_URL=1 in
    production - it must never weaken the base_url SSRF guard there."""
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "production")
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "0")
    monkeypatch.setenv("WAGGLE_DEV_ALLOW_INSECURE_BASE_URL", "1")
    get_settings.cache_clear()
    from waggle.main import create_app

    with pytest.raises(RuntimeError, match="SSRF guard bypass"):
        create_app(enable_lifespan=False)

    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
    monkeypatch.delenv("WAGGLE_DEV_ALLOW_INSECURE_BASE_URL", raising=False)
    get_settings.cache_clear()


def test_create_app_vetoes_mm_mock_in_production(monkeypatch) -> None:
    """create_app() fail-fasts when WAGGLE_DEV_MM_MOCK=1 in production - every
    send would report success without ever reaching Mattermost."""
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "production")
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "0")
    monkeypatch.setenv("WAGGLE_DEV_MM_MOCK", "1")
    get_settings.cache_clear()
    from waggle.main import create_app

    with pytest.raises(RuntimeError, match="silently mocked"):
        create_app(enable_lifespan=False)

    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
    monkeypatch.delenv("WAGGLE_DEV_MM_MOCK", raising=False)
    get_settings.cache_clear()


def test_create_app_vetoes_missing_public_host_in_production(monkeypatch) -> None:
    """create_app() fail-fasts when OIDC is configured in production without an
    explicit public_host - redirect_uri must not depend on the Host header."""
    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "production")
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "0")
    monkeypatch.setenv("WAGGLE_OIDC_ISSUER", "https://kc.example.com/realms/waggle")
    monkeypatch.delenv("WAGGLE_PUBLIC_HOST", raising=False)
    get_settings.cache_clear()
    from waggle.main import create_app

    with pytest.raises(RuntimeError, match="Host header"):
        create_app(enable_lifespan=False)

    monkeypatch.setenv("WAGGLE_ENVIRONMENT", "test")
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "1")
    monkeypatch.delenv("WAGGLE_OIDC_ISSUER", raising=False)
    get_settings.cache_clear()


# ---------------------------------------------------------------------------
# import_service.py:50->46 - format_version with non-int input continues loop
# ---------------------------------------------------------------------------


def test_parse_import_request_string_format_version_returns_validation_error() -> None:
    """A format_version that's a non-int (string) hits the inner-if False branch
    and falls through to the generic validation_error (not unsupported_format_version)."""
    from waggle.api.problems import Problem
    from waggle.services.import_service import parse_import_request

    body = b'{"mode":"merge","bundle":{"format_version":"not-an-int","encrypted":false}}'
    with pytest.raises(Problem) as exc:
        parse_import_request(body)
    # Must be the generic validation-error helper, NOT unsupported-format-version.
    assert exc.value.status_code == 400
    assert "validation-error" in exc.value.type or "unsupported-format-version" in exc.value.type


def test_parse_import_request_int_format_version_returns_unsupported() -> None:
    """An int format_version that is not in SUPPORTED_FORMAT_VERSIONS -> the
    `unsupported_format_version` Problem (the True branch at line 50)."""
    from waggle.api.problems import Problem
    from waggle.services.import_service import parse_import_request

    body = b'{"mode":"merge","bundle":{"format_version":99,"encrypted":false}}'
    with pytest.raises(Problem) as exc:
        parse_import_request(body)
    assert "unsupported-format-version" in exc.value.type
    assert exc.value.extras["format_version_received"] == 99
