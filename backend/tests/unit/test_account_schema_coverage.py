"""Coverage for the multi-server account schema validators + label helpers."""

import os
import uuid

from waggle.models import ConnectedAccount
from waggle.models.account import AccountStatus
from waggle.schemas.account import AccountCreate, AccountUpdate
from waggle.services import account_service


def test_account_create_label_none_passes_through() -> None:
    # Explicit None must hit the `if v is None: return None` branch.
    m = AccountCreate(token="abcdefghij12345", label=None)
    assert m.label is None


def test_account_create_label_blank_becomes_none() -> None:
    m = AccountCreate(token="abcdefghij12345", label="   ")
    assert m.label is None


def test_account_create_label_trimmed() -> None:
    m = AccountCreate(token="abcdefghij12345", label="  Werk  ")
    assert m.label == "Werk"


def test_account_update_label_none_passes_through() -> None:
    m = AccountUpdate(label=None)
    assert m.label is None


def test_account_update_label_blank_becomes_none() -> None:
    m = AccountUpdate(label="  ")
    assert m.label is None


def test_account_update_label_trimmed() -> None:
    m = AccountUpdate(label=" Digilab ")
    assert m.label == "Digilab"


def _account(
    meta: dict | None = None, base_url: str = "https://chat.example.com"
) -> ConnectedAccount:
    return ConnectedAccount(
        user_id="u",
        provider="mattermost",
        base_url=base_url,
        token_encrypted=b"x",
        meta=meta if meta is not None else {},
    )


def test_effective_label_prefers_meta_label() -> None:
    assert account_service.effective_label(_account({"label": "Werk"})) == "Werk"


def test_effective_label_falls_back_to_host() -> None:
    acc = _account({}, base_url="https://chat.example.com/api/v4")
    assert account_service.effective_label(acc) == "chat.example.com"


def test_effective_label_blank_label_falls_back() -> None:
    acc = _account({"label": "  "}, base_url="https://h.example.com/api/v4")
    assert account_service.effective_label(acc) == "h.example.com"


async def test_set_label_clears_when_empty(session, user_id) -> None:
    secret = os.environ["WAGGLE_SECRET_KEY"]
    from waggle.crypto import encrypt_token

    acc = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=encrypt_token("tok", secret),
        meta={"label": "Oud"},
    )
    session.add(acc)
    await session.flush()

    await account_service.set_label(session, acc, "Nieuw")
    assert acc.meta["label"] == "Nieuw"

    # Empty label hits the `else: meta.pop("label", None)` clear branch.
    await account_service.set_label(session, acc, "")
    assert "label" not in acc.meta


async def test_mark_account_status_by_id_marks_existing(session, user_id) -> None:
    from waggle.crypto import encrypt_token

    secret = os.environ["WAGGLE_SECRET_KEY"]
    acc = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://chat.example.com",
        token_encrypted=encrypt_token("tok", secret),
        meta={},
    )
    session.add(acc)
    await session.flush()

    await account_service.mark_account_status_by_id(session, acc.id, AccountStatus.EXPIRED, "gone")
    assert acc.status == "expired"
    assert acc.status_detail == "gone"


async def test_mark_account_status_by_id_noop_when_missing(session) -> None:
    # Unknown id -> the `if account is None: return` no-op branch.
    await account_service.mark_account_status_by_id(
        session, uuid.uuid4(), AccountStatus.EXPIRED, "x"
    )
