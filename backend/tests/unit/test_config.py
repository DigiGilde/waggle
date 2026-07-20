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


_ZAD_PG_VARS = (
    "DATABASE_SERVER_HOST",
    "DATABASE_SERVER_PORT",
    "DATABASE_SERVER_USER",
    "DATABASE_PASSWORD",
    "DATABASE_DB",
    "DATABASE_SCHEMA",
)


def _clear_zad_pg_env() -> dict[str, str]:
    """Pop the discrete ZAD Postgres vars; return them for restoration."""
    saved: dict[str, str] = {}
    for key in _ZAD_PG_VARS:
        value = os.environ.pop(key, None)
        if value is not None:
            saved[key] = value
    return saved


def _restore_env(saved: dict[str, str]) -> None:
    for key, value in saved.items():
        os.environ[key] = value


def test_database_url_defaults_to_sqlite_under_data_dir() -> None:
    """Without WAGGLE_DATABASE_URL or the ZAD binding, the SQLite file follows data_dir."""
    saved_url = os.environ.pop("WAGGLE_DATABASE_URL", None)
    saved_pg = _clear_zad_pg_env()
    saved_data_dir = os.environ.pop("WAGGLE_DATA_DIR", None)
    os.environ["WAGGLE_DATA_DIR"] = "/data"
    try:
        s = Settings()
        assert s.database_url == "sqlite+aiosqlite:////data/waggle.db"
    finally:
        os.environ.pop("WAGGLE_DATA_DIR", None)
        if saved_data_dir is not None:
            os.environ["WAGGLE_DATA_DIR"] = saved_data_dir
        _restore_env(saved_pg)
        if saved_url is not None:
            os.environ["WAGGLE_DATABASE_URL"] = saved_url


def test_database_url_built_from_zad_service_binding() -> None:
    """ZAD injects DATABASE_SERVER_HOST/PORT/USER + DATABASE_PASSWORD/DB; build asyncpg DSN."""
    saved_url = os.environ.pop("WAGGLE_DATABASE_URL", None)
    saved_pg = _clear_zad_pg_env()
    os.environ["DATABASE_SERVER_HOST"] = "db.zad.local"
    os.environ["DATABASE_SERVER_PORT"] = "5432"
    os.environ["DATABASE_SERVER_USER"] = "user"
    os.environ["DATABASE_PASSWORD"] = "pass"
    os.environ["DATABASE_DB"] = "waggle"
    try:
        s = Settings()
        assert s.database_url == "postgresql+asyncpg://user:pass@db.zad.local:5432/waggle"
        assert s.database_server_settings == {}
    finally:
        _clear_zad_pg_env()
        _restore_env(saved_pg)
        if saved_url is not None:
            os.environ["WAGGLE_DATABASE_URL"] = saved_url


def test_database_url_waggle_override_takes_precedence() -> None:
    """Explicit WAGGLE_DATABASE_URL overrides ZAD's discrete vars."""
    saved_url = os.environ.pop("WAGGLE_DATABASE_URL", None)
    saved_pg = _clear_zad_pg_env()
    os.environ["DATABASE_SERVER_HOST"] = "zad-host"
    os.environ["DATABASE_SERVER_PORT"] = "5432"
    os.environ["DATABASE_SERVER_USER"] = "zad"
    os.environ["DATABASE_PASSWORD"] = "zad"
    os.environ["DATABASE_DB"] = "zad-db"
    os.environ["WAGGLE_DATABASE_URL"] = (
        "postgresql+asyncpg://override:override@override-host:5432/override"
    )
    try:
        s = Settings()
        assert (
            s.database_url == "postgresql+asyncpg://override:override@override-host:5432/override"
        )
    finally:
        _clear_zad_pg_env()
        _restore_env(saved_pg)
        os.environ.pop("WAGGLE_DATABASE_URL", None)
        if saved_url is not None:
            os.environ["WAGGLE_DATABASE_URL"] = saved_url


def test_database_schema_forwards_to_server_settings() -> None:
    """DATABASE_SCHEMA -> asyncpg server_settings={'search_path': ...}."""
    saved_url = os.environ.pop("WAGGLE_DATABASE_URL", None)
    saved_pg = _clear_zad_pg_env()
    os.environ["DATABASE_SERVER_HOST"] = "host"
    os.environ["DATABASE_SERVER_PORT"] = "5432"
    os.environ["DATABASE_SERVER_USER"] = "user"
    os.environ["DATABASE_PASSWORD"] = "pass"
    os.environ["DATABASE_DB"] = "db"
    os.environ["DATABASE_SCHEMA"] = "waggle"
    try:
        s = Settings()
        assert s.database_url == "postgresql+asyncpg://user:pass@host:5432/db"
        assert s.database_server_settings == {"search_path": "waggle"}
    finally:
        _clear_zad_pg_env()
        _restore_env(saved_pg)
        if saved_url is not None:
            os.environ["WAGGLE_DATABASE_URL"] = saved_url


def test_database_password_url_encoded() -> None:
    """Special characters in the password are URL-encoded before assembly."""
    saved_url = os.environ.pop("WAGGLE_DATABASE_URL", None)
    saved_pg = _clear_zad_pg_env()
    os.environ["DATABASE_SERVER_HOST"] = "host"
    os.environ["DATABASE_SERVER_PORT"] = "5432"
    os.environ["DATABASE_SERVER_USER"] = "user"
    os.environ["DATABASE_PASSWORD"] = "p@ss w/ord:?#"
    os.environ["DATABASE_DB"] = "db"
    try:
        s = Settings()
        # `@`, `/`, `:`, `?`, `#` and space must all be percent-encoded so
        # the resulting DSN parses correctly back to the original credentials.
        assert "p%40ss+w%2Ford%3A%3F%23" in s.database_url
    finally:
        _clear_zad_pg_env()
        _restore_env(saved_pg)
        if saved_url is not None:
            os.environ["WAGGLE_DATABASE_URL"] = saved_url


def test_database_schema_alone_does_not_overwrite_explicit_url() -> None:
    """DATABASE_SCHEMA still adds server_settings even when WAGGLE_DATABASE_URL is explicit."""
    saved_url = os.environ.pop("WAGGLE_DATABASE_URL", None)
    saved_pg = _clear_zad_pg_env()
    os.environ["WAGGLE_DATABASE_URL"] = "postgresql+asyncpg://user:pass@host:5432/db"
    os.environ["DATABASE_SCHEMA"] = "myschema"
    try:
        s = Settings()
        assert s.database_url == "postgresql+asyncpg://user:pass@host:5432/db"
        assert s.database_server_settings == {"search_path": "myschema"}
    finally:
        _clear_zad_pg_env()
        _restore_env(saved_pg)
        os.environ.pop("WAGGLE_DATABASE_URL", None)
        if saved_url is not None:
            os.environ["WAGGLE_DATABASE_URL"] = saved_url


def test_database_no_schema_means_empty_server_settings() -> None:
    """Without DATABASE_SCHEMA the server_settings dict stays empty."""
    saved_url = os.environ.pop("WAGGLE_DATABASE_URL", None)
    saved_pg = _clear_zad_pg_env()
    os.environ["WAGGLE_DATABASE_URL"] = "postgresql+asyncpg://user:pass@host:5432/db"
    try:
        s = Settings()
        assert s.database_server_settings == {}
    finally:
        _clear_zad_pg_env()
        _restore_env(saved_pg)
        os.environ.pop("WAGGLE_DATABASE_URL", None)
        if saved_url is not None:
            os.environ["WAGGLE_DATABASE_URL"] = saved_url
