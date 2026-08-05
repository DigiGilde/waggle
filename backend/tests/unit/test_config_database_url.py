"""Database-URL resolution: no URL is fatal, and only Postgres is accepted."""

import pytest


def test_missing_database_url_raises(monkeypatch):
    from waggle.config import Settings

    monkeypatch.delenv("WAGGLE_DATABASE_URL", raising=False)
    monkeypatch.delenv("DATABASE_SERVER_HOST", raising=False)

    with pytest.raises(ValueError, match="WAGGLE_DATABASE_URL"):
        Settings()


def test_database_url_from_env_file_is_accepted(monkeypatch, tmp_path):
    """A URL supplied through .env resolves without an env var of the same name.

    pydantic-settings loads an env-file into the model field, never into
    os.environ, so a validator keyed on os.environ rejects the documented
    dev-setup route.
    """
    from waggle.config import Settings

    monkeypatch.delenv("WAGGLE_DATABASE_URL", raising=False)
    monkeypatch.delenv("DATABASE_SERVER_HOST", raising=False)
    env_file = tmp_path / ".env"
    env_file.write_text(
        "WAGGLE_DATABASE_URL=postgresql+asyncpg://waggle:waggle@localhost:5432/waggle\n",
        encoding="utf-8",
    )

    settings = Settings(_env_file=str(env_file))

    assert settings.database_url == "postgresql+asyncpg://waggle:waggle@localhost:5432/waggle"


@pytest.mark.parametrize("environment", ["development", "production", "test"])
def test_non_postgres_url_is_rejected(monkeypatch, environment):
    """No environment may opt out: a non-Postgres URL runs with foreign keys
    unenforced, which is exactly the guarantee the composite tenant FKs carry."""
    from waggle.config import Settings

    monkeypatch.setenv("WAGGLE_ENVIRONMENT", environment)
    monkeypatch.setenv("WAGGLE_DATABASE_URL", "sqlite+aiosqlite:///./data/waggle.db")

    with pytest.raises(ValueError, match="postgresql\\+asyncpg"):
        Settings()
