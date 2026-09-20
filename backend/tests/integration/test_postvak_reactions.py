"""Integration tests for reacting to an unread Mattermost message.

Reacting from the Postvak is the cheap triage gesture: it must reach Mattermost
and leave nothing behind here. So these tests assert on the calls the router
made (and, for the protections, on the calls it did *not* make) and on the
cards and outgoing tables staying empty - not on a status code that could be
right while the database is wrong.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from sqlalchemy import select

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import (
    MattermostError,
    MattermostTokenInvalidError,
    MMChannelMembership,
    MMUser,
)
from waggle.models import Card, ConnectedAccount, OutgoingPost
from waggle.services import mm_targets_service


def _id(prefix: str) -> str:
    """A 26-char lowercase-alphanumeric id, the shape MM uses."""
    return (prefix + "0" * 26)[:26]


ME = _id("me")
C_OPEN = _id("copen")
C_NOMEMBER = _id("cnomem")
P_UNREAD = _id("punread")
P_FOREIGN = _id("pforeign")


@pytest.fixture(autouse=True)
def _isolated_data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("WAGGLE_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    mm_targets_service._cache.clear()
    yield
    get_settings.cache_clear()
    mm_targets_service._cache.clear()


async def _seed_account(session, user_id) -> ConnectedAccount:
    secret = get_settings().secret_key.get_secret_value()
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url="https://mm.example/api/v4",
        token_encrypted=encrypt_token("valid-mm-token", secret),
        meta={"user_id": ME},
        status="ok",
    )
    session.add(account)
    await session.commit()
    return account


class FakeMM:
    """Records every Mattermost call the router makes, and answers it."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.added: list[dict[str, str]] = []
        self.removed: list[dict[str, str]] = []
        self.memberships = [
            MMChannelMembership(
                channel_id=C_OPEN,
                msg_count=0,
                msg_count_root=0,
                mention_count=0,
                mention_count_root=0,
                last_viewed_at_ms=1_000,
                muted=False,
            )
        ]
        self.write_error: Exception | None = None

    def called(self, name: str) -> bool:
        return name in self.calls

    def install(self, monkeypatch) -> None:
        from waggle.integrations import mattermost as mm

        fake = self

        def record(name):
            def wrapper(fn):
                async def inner(self, *args, **kwargs):
                    fake.calls.append(name)
                    return await fn(*args, **kwargs)

                return inner

            return wrapper

        @record("verify_token")
        async def verify_token():
            return MMUser(id=ME, username="me", display_name="Me")

        @record("list_my_channel_memberships")
        async def list_my_channel_memberships():
            return fake.memberships

        @record("get_post")
        async def get_post(post_id: str) -> dict[str, Any]:
            if post_id == P_FOREIGN:
                return {"id": P_FOREIGN, "channel_id": _id("cother"), "root_id": ""}
            return {"id": post_id, "channel_id": C_OPEN, "root_id": ""}

        @record("add_reaction")
        async def add_reaction(*, user_id: str, post_id: str, emoji_name: str) -> None:
            if fake.write_error:
                raise fake.write_error
            fake.added.append({"user_id": user_id, "post_id": post_id, "emoji": emoji_name})

        @record("remove_reaction")
        async def remove_reaction(*, user_id: str, post_id: str, emoji_name: str) -> None:
            if fake.write_error:
                raise fake.write_error
            fake.removed.append({"user_id": user_id, "post_id": post_id, "emoji": emoji_name})

        for name, fn in [
            ("verify_token", verify_token),
            ("list_my_channel_memberships", list_my_channel_memberships),
            ("get_post", get_post),
            ("add_reaction", add_reaction),
            ("remove_reaction", remove_reaction),
        ]:
            monkeypatch.setattr(mm.MattermostClient, name, fn)


@pytest.fixture
def mm(monkeypatch) -> FakeMM:
    fake = FakeMM()
    fake.install(monkeypatch)
    return fake


def _body(account_id: uuid.UUID, **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "account_id": str(account_id),
        "channel_id": C_OPEN,
        "post_id": P_UNREAD,
        "emoji": "+1",
    }
    body.update(over)
    return body


def _delete_url(account_id: uuid.UUID, *, post_id: str = P_UNREAD, emoji: str = "+1") -> str:
    return f"/api/mm/reactions/{post_id}/{emoji}?account_id={account_id}&channel_id={C_OPEN}"


async def _cards(session, user_id) -> list[Card]:
    rows = await session.execute(select(Card).where(Card.user_id == user_id))
    return list(rows.scalars().all())


async def _outgoing(session, user_id) -> list[OutgoingPost]:
    rows = await session.execute(select(OutgoingPost).where(OutgoingPost.user_id == user_id))
    return list(rows.scalars().all())


# ------------------------------------------------------------- happy path ----


async def test_reacting_reaches_mattermost_and_stores_nothing(
    logged_in_client, session, user_id, mm
):
    """The whole point: the emoji lands in Mattermost under the caller's own
    user, and Waggle's archive is untouched."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reactions", json=_body(acct.id))

    assert r.status_code == 201, r.text
    assert r.json() == {"emoji": "+1"}
    assert mm.added == [{"user_id": ME, "post_id": P_UNREAD, "emoji": "+1"}]
    assert await _cards(session, user_id) == []
    assert await _outgoing(session, user_id) == []


async def test_reacting_creates_no_card_even_after_several_reactions(
    logged_in_client, session, user_id, mm
):
    """The archive assertion, repeated across the pair: neither direction may
    leave a row behind."""
    acct = await _seed_account(session, user_id)

    await logged_in_client.post("/api/mm/reactions", json=_body(acct.id))
    await logged_in_client.post("/api/mm/reactions", json=_body(acct.id, emoji="eyes"))
    r = await logged_in_client.delete(_delete_url(acct.id))

    assert r.status_code == 204, r.text
    assert await _cards(session, user_id) == []
    assert await _outgoing(session, user_id) == []


async def test_removing_a_reaction_answers_204_and_names_the_caller(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.delete(_delete_url(acct.id))

    assert r.status_code == 204, r.text
    assert mm.removed == [{"user_id": ME, "post_id": P_UNREAD, "emoji": "+1"}]


# ------------------------------------------------------------- protections ---


async def test_a_channel_you_are_not_in_is_not_found_without_a_lookup(
    logged_in_client, session, user_id, mm
):
    """404, never 403 - and neither the post nor the reaction is ever touched:
    the channel and team name caches are process-wide and would leak a name."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reactions", json=_body(acct.id, channel_id=C_NOMEMBER))

    assert r.status_code == 404
    assert not mm.called("get_post")
    assert not mm.called("add_reaction")
    assert await _cards(session, user_id) == []


async def test_a_channel_you_are_not_in_is_not_found_when_removing(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.delete(
        f"/api/mm/reactions/{P_UNREAD}/+1?account_id={acct.id}&channel_id={C_NOMEMBER}"
    )

    assert r.status_code == 404
    assert not mm.called("get_post")
    assert not mm.called("remove_reaction")


async def test_a_post_from_another_channel_is_refused(logged_in_client, session, user_id, mm):
    """Otherwise a caller reacts in a channel it named but the post is not in."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reactions", json=_body(acct.id, post_id=P_FOREIGN))

    assert r.status_code == 400
    assert not mm.called("add_reaction")


async def test_an_account_that_is_not_yours_is_not_found(logged_in_client, session, user_id, mm):
    await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reactions", json=_body(uuid.uuid4()))

    assert r.status_code == 404
    assert not mm.called("list_my_channel_memberships")


async def test_an_id_that_is_not_a_mattermost_id_is_refused_before_any_call(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reactions", json=_body(acct.id, post_id="nope"))

    assert r.status_code == 422
    assert mm.calls == []


async def test_an_emoji_name_that_could_traverse_the_path_is_refused(
    logged_in_client, session, user_id, mm
):
    """The name ends up in the URL the MM client builds."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reactions", json=_body(acct.id, emoji="../../admin"))

    assert r.status_code == 422
    assert mm.calls == []


async def test_a_card_only_field_is_a_loud_422(logged_in_client, session, user_id, mm):
    """There is no card here, so a card-shaped payload must not half-work."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/mm/reactions", json=_body(acct.id, card_id=str(acct.id)))

    assert r.status_code == 422
    assert mm.calls == []


async def test_an_invalid_token_answers_401(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.write_error = MattermostTokenInvalidError("unauthorized")

    r = await logged_in_client.post("/api/mm/reactions", json=_body(acct.id))

    assert r.status_code == 401


async def test_a_mattermost_failure_answers_502_without_the_upstream_body(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.write_error = MattermostError("add_reaction failed: HTTP 500")

    r = await logged_in_client.delete(_delete_url(acct.id))

    assert r.status_code == 502
    assert "HTTP 500" not in r.text


async def test_read_only_mode_refuses_before_touching_mattermost(
    logged_in_client, session, user_id, mm, monkeypatch
):
    acct = await _seed_account(session, user_id)
    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()

    r = await logged_in_client.post("/api/mm/reactions", json=_body(acct.id))

    assert r.status_code == 503
    assert mm.calls == []
