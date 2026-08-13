"""Unit tests for the dev synthetic-user registry helpers."""

import pytest

from devtools.synthetic_users import DEV_SYNTHETIC_USERS, synthetic_user_directory
from waggle.config import (
    DEV_SYNTHETIC_OIDC_SUB,
    register_dev_personas,
    synthetic_sub_for,
    synthetic_user_by_key,
)


@pytest.fixture(autouse=True)
def _registered_personas():
    """create_app registers the personas; these tests exercise the helpers
    without building an app, so they register (and restore) them by hand."""
    register_dev_personas(DEV_SYNTHETIC_USERS)
    yield
    register_dev_personas([])


def test_synthetic_sub_for_defaults_to_primary_when_absent() -> None:
    assert synthetic_sub_for({}) == DEV_SYNTHETIC_OIDC_SUB
    assert synthetic_sub_for({"sub": "waggle-user"}) == DEV_SYNTHETIC_OIDC_SUB


def test_synthetic_sub_for_ignores_unknown_dev_user() -> None:
    # A forged/unknown dev_user must not impersonate - it lands on primary.
    assert synthetic_sub_for({"dev_user": "not-a-persona"}) == DEV_SYNTHETIC_OIDC_SUB


def test_synthetic_sub_for_resolves_known_persona() -> None:
    noor = next(u for u in DEV_SYNTHETIC_USERS if u["key"] == "noor")
    assert synthetic_sub_for({"dev_user": noor["oidc_sub"]}) == noor["oidc_sub"]


def test_synthetic_sub_for_without_registered_personas_is_primary_only() -> None:
    """An app built with WAGGLE_DEV_SYNTHETIC_AUTH=0 registers no personas, so
    even a correctly-named persona resolves to the primary synthetic user -
    there is nothing to switch to."""
    noor = next(u for u in DEV_SYNTHETIC_USERS if u["key"] == "noor")
    register_dev_personas([])

    assert synthetic_sub_for({"dev_user": noor["oidc_sub"]}) == DEV_SYNTHETIC_OIDC_SUB


def test_synthetic_user_by_key() -> None:
    assert synthetic_user_by_key("sam")["oidc_sub"] == DEV_SYNTHETIC_OIDC_SUB
    assert synthetic_user_by_key("noor")["key"] == "noor"
    assert synthetic_user_by_key("ghost") is None


def test_synthetic_user_directory_is_public_safe() -> None:
    directory = synthetic_user_directory()
    assert len(directory) == len(DEV_SYNTHETIC_USERS)
    for entry in directory:
        # Only inert display metadata - no oidc_sub / email leaked.
        assert set(entry.keys()) == {"key", "name"}
