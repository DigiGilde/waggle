"""Tests for Settings."""

import os

from waggle.config import Settings


def test_settings_loads_from_env() -> None:
    s = Settings()
    assert s.environment == "test"
    # Whatever WAGGLE_DATABASE_URL points at must look like a real URL with a
    # driver. Don't pin to sqlite here — CI runs the same suite against
    # Postgres to catch portability bugs.
    assert "://" in s.database_url
    assert s.secret_key.get_secret_value()


def test_cookie_secure_in_production() -> None:
    os.environ["WAGGLE_ENVIRONMENT"] = "production"
    try:
        s = Settings()
        assert s.cookie_secure is True
    finally:
        os.environ["WAGGLE_ENVIRONMENT"] = "test"


def test_cookie_insecure_in_development() -> None:
    os.environ["WAGGLE_ENVIRONMENT"] = "development"
    try:
        s = Settings()
        assert s.cookie_secure is False
    finally:
        os.environ["WAGGLE_ENVIRONMENT"] = "test"


def test_allowed_origins_parsing() -> None:
    os.environ["WAGGLE_ALLOWED_ORIGINS"] = "https://a.example.com,https://b.example.com,"
    try:
        s = Settings()
        origins = s.allowed_origins_list
        assert origins == ["https://a.example.com", "https://b.example.com"]
    finally:
        os.environ.pop("WAGGLE_ALLOWED_ORIGINS", None)


def test_database_url_zad_postgresql_gets_asyncpg_prefix() -> None:
    """ZAD injects DATABASE_SERVER_FULL as `postgresql://...`; we need `postgresql+asyncpg://...`."""
    saved_url = os.environ.pop("WAGGLE_DATABASE_URL", None)
    os.environ["DATABASE_SERVER_FULL"] = "postgresql://user:pass@db.zad.local:5432/waggle"
    try:
        s = Settings()
        assert s.database_url == "postgresql+asyncpg://user:pass@db.zad.local:5432/waggle"
    finally:
        os.environ.pop("DATABASE_SERVER_FULL", None)
        if saved_url is not None:
            os.environ["WAGGLE_DATABASE_URL"] = saved_url


def test_database_url_waggle_override_takes_precedence() -> None:
    """Explicit WAGGLE_DATABASE_URL overrides ZAD's DATABASE_SERVER_FULL."""
    saved_url = os.environ.pop("WAGGLE_DATABASE_URL", None)
    os.environ["DATABASE_SERVER_FULL"] = "postgresql://zad:zad@zad-host:5432/zad-db"
    os.environ["WAGGLE_DATABASE_URL"] = (
        "postgresql+asyncpg://override:override@override-host:5432/override"
    )
    try:
        s = Settings()
        assert (
            s.database_url == "postgresql+asyncpg://override:override@override-host:5432/override"
        )
    finally:
        os.environ.pop("DATABASE_SERVER_FULL", None)
        os.environ.pop("WAGGLE_DATABASE_URL", None)
        if saved_url is not None:
            os.environ["WAGGLE_DATABASE_URL"] = saved_url


def test_database_url_already_prefixed_url_unchanged() -> None:
    """An explicit `postgresql+asyncpg://` URL must not be double-prefixed."""
    saved_url = os.environ.pop("WAGGLE_DATABASE_URL", None)
    os.environ["WAGGLE_DATABASE_URL"] = "postgresql+asyncpg://user:pass@host:5432/db"
    try:
        s = Settings()
        assert s.database_url == "postgresql+asyncpg://user:pass@host:5432/db"
    finally:
        os.environ.pop("WAGGLE_DATABASE_URL", None)
        if saved_url is not None:
            os.environ["WAGGLE_DATABASE_URL"] = saved_url
