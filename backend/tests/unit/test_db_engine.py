"""The engine is Postgres-only and forwards the ZAD search_path."""

from unittest.mock import MagicMock, patch

import waggle.db as db_module


def test_engine_forwards_search_path_from_settings():
    fake_settings = MagicMock()
    fake_settings.database_url = "postgresql+asyncpg://user:pass@db.invalid:5432/x"
    fake_settings.database_server_settings = {"search_path": "tenant_schema"}

    db_module.reset_engine_for_tests()
    try:
        with (
            patch.object(db_module, "get_settings", return_value=fake_settings),
            patch.object(
                db_module, "create_async_engine", return_value=MagicMock(name="engine")
            ) as create_mock,
        ):
            db_module.get_engine()
        assert create_mock.call_args.kwargs["connect_args"] == {
            "server_settings": {"search_path": "tenant_schema"}
        }
    finally:
        db_module.reset_engine_for_tests()


def test_engine_recycles_stale_pooled_connections():
    """pool_pre_ping is load-bearing on ZAD: the shared Postgres primary gets
    liveness-killed under load, and without it a stale pooled connection raises
    on first use instead of being replaced."""
    fake_settings = MagicMock()
    fake_settings.database_url = "postgresql+asyncpg://user:pass@db.invalid:5432/x"
    fake_settings.database_server_settings = {}

    db_module.reset_engine_for_tests()
    try:
        with (
            patch.object(db_module, "get_settings", return_value=fake_settings),
            patch.object(
                db_module, "create_async_engine", return_value=MagicMock(name="engine")
            ) as create_mock,
        ):
            db_module.get_engine()
        assert create_mock.call_args.kwargs["pool_pre_ping"] is True
    finally:
        db_module.reset_engine_for_tests()


def test_engine_hides_bind_parameters_in_error_text():
    """StatementError.__str__ appends [parameters: ...], which for a card
    insert is the message text; hide_parameters keeps it out of logs."""
    fake_settings = MagicMock()
    fake_settings.database_url = "postgresql+asyncpg://user:pass@db.invalid:5432/x"
    fake_settings.database_server_settings = {}

    db_module.reset_engine_for_tests()
    try:
        with (
            patch.object(db_module, "get_settings", return_value=fake_settings),
            patch.object(
                db_module, "create_async_engine", return_value=MagicMock(name="engine")
            ) as create_mock,
        ):
            db_module.get_engine()
        assert create_mock.call_args.kwargs["hide_parameters"] is True
    finally:
        db_module.reset_engine_for_tests()


def test_get_engine_returns_memoized_instance_on_second_call():
    db_module.reset_engine_for_tests()
    try:
        first = db_module.get_engine()
        with patch.object(
            db_module, "create_async_engine", side_effect=AssertionError("must not re-create")
        ):
            second = db_module.get_engine()
        assert second is first
    finally:
        db_module.reset_engine_for_tests()


def test_get_engine_without_server_settings_passes_no_connect_args():
    """A Postgres deployment without a custom schema has empty server_settings."""
    fake_settings = MagicMock()
    fake_settings.database_url = "postgresql+asyncpg://user:pass@db.invalid:5432/x"
    fake_settings.database_server_settings = {}

    db_module.reset_engine_for_tests()
    try:
        with (
            patch.object(db_module, "get_settings", return_value=fake_settings),
            patch.object(
                db_module, "create_async_engine", return_value=MagicMock(name="engine")
            ) as create_mock,
        ):
            db_module.get_engine()
        assert create_mock.call_args.kwargs["connect_args"] == {}
    finally:
        db_module.reset_engine_for_tests()
