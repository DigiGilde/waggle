"""Integration tests for POST /api/cards/from-post - promoting a message.

Two properties carry this file, and both are asserted on the recorded
Mattermost calls rather than on the response body alone:

- the post is saved in Mattermost **before** the card row is inserted, because
  an active card outside the flagged set is auto-completed by the very next
  sync run as `externally_unsaved`, and the compensating unsave runs when the
  insert fails;
- an untrusted channel id is refused off the caller's own membership list,
  before any lookup that would put another tenant's channel name in the
  process-level cache.
"""

from __future__ import annotations

import uuid
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import select

from waggle.config import get_settings
from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import (
    MattermostError,
    MattermostTokenInvalidError,
    MMChannel,
    MMChannelMembership,
    MMUser,
)
from waggle.models import Card, ConnectedAccount
from waggle.models.base import utcnow
from waggle.models.card import CardCleanupStatus
from waggle.services import card_service


def _id(prefix: str) -> str:
    return (prefix + "0" * 26)[:26]


ME = _id("me")
OTHER = _id("other")
TEAM = _id("team")
C_OPEN = _id("copen")
C_DM = _id("cdm")
C_NOMEMBER = _id("cnomem")
P_ROOT = _id("proot")
P_REPLY = _id("preply")
P_FOREIGN = _id("pforeign")
P_DM = _id("pdm")


async def _seed_account(session, user_id, *, owner_id=None) -> ConnectedAccount:
    secret = get_settings().secret_key.get_secret_value()
    account = ConnectedAccount(
        user_id=owner_id or user_id,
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
        # The flagged set on the server, so a stranded save is visible.
        self.saved: set[str] = set()
        self.memberships = [
            MMChannelMembership(
                channel_id=cid,
                msg_count=0,
                msg_count_root=0,
                mention_count=0,
                mention_count_root=0,
                last_viewed_at_ms=1_000,
                muted=False,
            )
            for cid in (C_OPEN, C_DM)
        ]
        self.lookup_error: Exception | None = None
        self.save_error: Exception | None = None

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
            if fake.lookup_error:
                raise fake.lookup_error
            return fake.memberships

        @record("get_post")
        async def get_post(post_id: str) -> dict[str, Any]:
            if post_id == P_FOREIGN:
                return {"id": P_FOREIGN, "channel_id": _id("cother"), "root_id": ""}
            if post_id == P_DM:
                return {"id": P_DM, "channel_id": C_DM, "root_id": ""}
            if post_id == P_REPLY:
                return {"id": P_REPLY, "channel_id": C_OPEN, "root_id": P_ROOT}
            return {"id": post_id, "channel_id": C_OPEN, "root_id": ""}

        @record("get_channel")
        async def get_channel(channel_id: str, ttl: float = 3600.0) -> MMChannel:
            if channel_id == C_DM:
                return MMChannel(
                    id=C_DM, name=f"{ME}__{OTHER}", display_name="", team_id="", type="D"
                )
            return MMChannel(
                id=channel_id,
                name="ontwikkeling",
                display_name="Ontwikkeling",
                team_id=TEAM,
                type="O",
            )

        @record("get_team_slug")
        async def get_team_slug(team_id: str, ttl: float = 3600.0) -> str:
            return "team-slug" if team_id else ""

        @record("get_my_first_team_slug")
        async def get_my_first_team_slug(ttl: float = 3600.0) -> str:
            return "eerste-team"

        @record("save_post")
        async def save_post(user_id: str, post_id: str) -> None:
            if fake.save_error:
                raise fake.save_error
            fake.saved.add(post_id)

        @record("unsave_post")
        async def unsave_post(user_id: str, post_id: str) -> None:
            fake.saved.discard(post_id)

        for name, fn in [
            ("verify_token", verify_token),
            ("list_my_channel_memberships", list_my_channel_memberships),
            ("get_post", get_post),
            ("get_channel", get_channel),
            ("get_team_slug", get_team_slug),
            ("get_my_first_team_slug", get_my_first_team_slug),
            ("save_post", save_post),
            ("unsave_post", unsave_post),
        ]:
            monkeypatch.setattr(mm.MattermostClient, name, fn)


@pytest.fixture
def mm(monkeypatch) -> FakeMM:
    fake = FakeMM()
    fake.install(monkeypatch)
    return fake


def _body(account_id: uuid.UUID, **over: Any) -> dict[str, Any]:
    body = {
        "account_id": str(account_id),
        "channel_id": C_OPEN,
        "post_id": P_ROOT,
        "track": "todo",
        "stage": "doe-nu",
    }
    body.update(over)
    return body


async def _cards(session, user_id) -> list[Card]:
    rows = await session.execute(select(Card).where(Card.user_id == user_id))
    return list(rows.scalars().all())


# ------------------------------------------------------------- happy path ----


async def test_promoting_saves_the_post_and_makes_an_active_card(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id))

    assert r.status_code == 201, r.text
    body = r.json()
    assert body["created"] is True
    card = body["card"]
    assert card["source_id"] == P_ROOT
    assert card["track"] == "todo"
    assert card["completed_at"] is None
    assert card["started_at"] is not None
    assert card["cleanup_status"] == "not_applicable"
    assert card["source_data"] == {
        "post_id": P_ROOT,
        "channel_id": C_OPEN,
        "channel_name": "ontwikkeling",
        "permalink": "https://mm.example/team-slug/pl/" + P_ROOT,
        "thread_root_id": P_ROOT,
        "auto_done_reason": None,
    }
    # The invariant: an active card is a saved Mattermost post.
    assert mm.saved == {P_ROOT}


async def test_the_post_is_saved_before_the_card_is_inserted(
    logged_in_client, session, user_id, mm, monkeypatch
):
    """The reverse order eats the user's work silently: between the insert and
    the save, the card is active and unsaved, which the next sync run
    auto-completes as `externally_unsaved`."""
    acct = await _seed_account(session, user_id)
    real = card_service.promote_post

    async def recorded(*args, **kwargs):
        mm.calls.append("promote_post")
        return await real(*args, **kwargs)

    monkeypatch.setattr(card_service, "promote_post", recorded)

    r = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id))

    assert r.status_code == 201, r.text
    assert mm.calls[-2:] == ["save_post", "promote_post"]


async def test_a_failed_insert_unsaves_the_post_again(
    logged_in_client, session, user_id, mm, monkeypatch
):
    """Compensation, because the save already happened. Without it the user
    ends up with a saved post and no card - which sync then turns into a card
    of its own, on the wrong track and with no started_at."""
    acct = await _seed_account(session, user_id)

    async def boom(*args, **kwargs):
        raise RuntimeError("insert failed")

    monkeypatch.setattr(card_service, "promote_post", boom)

    with pytest.raises(RuntimeError):
        await logged_in_client.post("/api/cards/from-post", json=_body(acct.id))

    assert mm.calls[-2:] == ["save_post", "unsave_post"]
    assert mm.saved == set()
    assert await _cards(session, user_id) == []


async def test_promoting_to_the_reading_list_takes_no_stage(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        "/api/cards/from-post",
        json=_body(acct.id, track="reading_list", stage=None),
    )

    assert r.status_code == 201, r.text
    assert r.json()["card"]["track"] == "reading_list"
    assert r.json()["card"]["started_at"] is None


async def test_a_backlog_promote_is_seen_but_not_started(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id, stage="backlog"))

    assert r.status_code == 201, r.text
    card = r.json()["card"]
    assert card["started_at"] is None
    assert card["viewed_at"] is not None


async def test_a_reply_carries_the_thread_it_belongs_to(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id, post_id=P_REPLY))

    assert r.status_code == 201, r.text
    assert r.json()["card"]["source_data"]["thread_root_id"] == P_ROOT


async def test_a_dm_falls_back_to_the_first_team_for_its_permalink(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        "/api/cards/from-post", json=_body(acct.id, channel_id=C_DM, post_id=P_DM)
    )

    assert r.status_code == 201, r.text
    assert "/eerste-team/pl/" in r.json()["card"]["source_data"]["permalink"]


# ---------------------------------------------------------------- revival ----


async def test_a_repeat_promote_revives_the_card_rather_than_doing_nothing(
    logged_in_client, session, user_id, mm
):
    """A no-op would leave a completed card that sync skips forever, while the
    save it just re-applied is never undone: every repeat promote would strand
    another saved post in Mattermost."""
    acct = await _seed_account(session, user_id)
    first = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id))
    assert first.status_code == 201, first.text

    card = (await _cards(session, user_id))[0]
    card.completed_at = utcnow()
    card.cleanup_status = CardCleanupStatus.SUCCEEDED
    card.source_data = {**card.source_data, "auto_done_reason": "externally_unsaved"}
    await session.commit()
    # A SUCCEEDED cleanup means Mattermost has unsaved it, so the first promote's
    # entry must not stand in for the save this one has to make.
    mm.saved.clear()
    saves_before = mm.calls.count("save_post")

    again = await logged_in_client.post(
        "/api/cards/from-post", json=_body(acct.id, track="reading_list", stage=None)
    )

    assert again.status_code == 200, again.text
    body = again.json()
    assert body["created"] is False
    # Which card it was, so the UI can say "deze stond al op je leeslijst".
    assert body["card"]["id"] == str(card.id)
    assert body["card"]["completed_at"] is None
    assert body["card"]["track"] == "reading_list"
    assert body["card"]["cleanup_status"] == "not_applicable"
    assert body["card"]["source_data"]["auto_done_reason"] is None
    assert len(await _cards(session, user_id)) == 1
    # The revived card is saved again, not merely assumed to still be: an active
    # card outside the flagged set is auto-completed within one sync interval.
    assert mm.calls.count("save_post") == saves_before + 1
    assert mm.saved == {P_ROOT}


# --------------------------------------------------------------- refusals ----


async def test_a_channel_you_are_not_in_is_refused_before_any_lookup(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        "/api/cards/from-post", json=_body(acct.id, channel_id=C_NOMEMBER)
    )

    assert r.status_code == 404, r.text
    assert mm.calls == ["list_my_channel_memberships"]
    assert not mm.called("get_post")
    assert not mm.called("get_channel")
    assert not mm.called("save_post")
    assert await _cards(session, user_id) == []


async def test_a_post_from_another_channel_is_refused_and_nothing_is_saved(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id, post_id=P_FOREIGN))

    assert r.status_code == 400, r.text
    assert not mm.called("save_post")
    assert await _cards(session, user_id) == []


async def test_a_stage_on_the_reading_list_is_refused(logged_in_client, session, user_id, mm):
    """The reading list has one place to arrive, so a stage there is a caller
    that thinks it is somewhere else - a 422, not a silently ignored field."""
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post(
        "/api/cards/from-post", json=_body(acct.id, track="reading_list", stage="doe-nu")
    )

    assert r.status_code == 422, r.text
    assert mm.calls == []


async def test_the_task_list_needs_a_stage(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)

    r = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id, stage=None))

    assert r.status_code == 422, r.text
    assert mm.calls == []


# ------------------------------------------------------------ bubble-up ----


async def test_a_bubble_up_promote_hides_the_card_until_the_chosen_time(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    future = (utcnow() + timedelta(days=1)).isoformat().replace("+00:00", "Z")

    r = await logged_in_client.post(
        "/api/cards/from-post", json=_body(acct.id, bubble_up_at=future)
    )

    assert r.status_code == 201, r.text
    card = r.json()["card"]
    assert card["bubble_up_at"] == future
    # started_at is set (like a 'doe-nu' promote), so it surfaces at Doe nu
    # once the bubble time passes rather than reverting to Nieuw/Backlog.
    assert card["started_at"] is not None
    assert mm.saved == {P_ROOT}


async def test_a_past_bubble_up_at_is_refused(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    past = (utcnow() - timedelta(days=1)).isoformat().replace("+00:00", "Z")

    r = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id, bubble_up_at=past))

    assert r.status_code == 422, r.text
    assert mm.calls == []


async def test_a_bubble_up_at_on_the_reading_list_is_refused(
    logged_in_client, session, user_id, mm
):
    """The reading list has one place to arrive, same as `stage`."""
    acct = await _seed_account(session, user_id)
    future = (utcnow() + timedelta(days=1)).isoformat().replace("+00:00", "Z")

    r = await logged_in_client.post(
        "/api/cards/from-post",
        json=_body(acct.id, track="reading_list", stage=None, bubble_up_at=future),
    )

    assert r.status_code == 422, r.text
    assert mm.calls == []


async def test_an_account_that_is_not_yours_is_a_404(
    logged_in_client, session, user_id, mm, oidc_user
):
    acct = await _seed_account(session, user_id, owner_id=oidc_user.id)

    r = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id))

    assert r.status_code == 404, r.text
    assert mm.calls == []


async def test_an_expired_token_is_a_401(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.lookup_error = MattermostTokenInvalidError("unauthorized")

    r = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id))

    assert r.status_code == 401, r.text
    assert await _cards(session, user_id) == []


async def test_a_failed_save_leaves_no_card(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.save_error = MattermostError("mattermost down", status_code=502)

    r = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id))

    assert r.status_code == 502, r.text
    assert mm.saved == set()
    assert await _cards(session, user_id) == []


async def test_a_mattermost_failure_during_the_lookup_is_not_a_save(
    logged_in_client, session, user_id, mm
):
    acct = await _seed_account(session, user_id)
    mm.lookup_error = MattermostError("mattermost down", status_code=503)

    r = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id))

    assert r.status_code == 502, r.text
    assert not mm.called("save_post")


async def test_a_token_that_dies_on_the_save_is_a_401(logged_in_client, session, user_id, mm):
    acct = await _seed_account(session, user_id)
    mm.save_error = MattermostTokenInvalidError("unauthorized")

    r = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id))

    assert r.status_code == 401, r.text
    assert await _cards(session, user_id) == []


async def test_dry_run_refuses_to_write_to_mattermost(
    logged_in_client, session, user_id, mm, monkeypatch
):
    acct = await _seed_account(session, user_id)
    monkeypatch.setenv("WAGGLE_DRY_RUN", "1")
    get_settings.cache_clear()

    r = await logged_in_client.post("/api/cards/from-post", json=_body(acct.id))

    assert r.status_code == 503, r.text
    assert mm.calls == []
    get_settings.cache_clear()


async def test_a_failed_revive_does_not_unsave_a_card_that_owns_its_save(
    logged_in_client, session, user_id, mm, monkeypatch
):
    """Compensation is only for a save this call made. A card that was already
    there owns its own save, so unsaving it would leave it active and unsaved -
    the exact divergence the save-before-insert ordering exists to prevent."""
    acct = await _seed_account(session, user_id)
    body = _body(acct.id)
    revive = _body(acct.id, track="reading_list", stage=None)
    post_id = body["post_id"]
    first = await logged_in_client.post("/api/cards/from-post", json=body)
    assert first.status_code == 201, first.text

    card = (await _cards(session, user_id))[0]
    card.completed_at = utcnow()
    card.cleanup_status = CardCleanupStatus.SUCCEEDED
    await session.commit()

    async def boom(*args, **kwargs):
        raise RuntimeError("write failed")

    monkeypatch.setattr("waggle.api.cards.card_service.promote_post", boom)

    with pytest.raises(RuntimeError):
        await logged_in_client.post("/api/cards/from-post", json=revive)

    assert not mm.called("unsave_post")
    assert mm.saved == {post_id}
