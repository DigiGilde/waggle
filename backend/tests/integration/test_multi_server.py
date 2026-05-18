"""Multi-server isolation tests (issue #74).

Covers the two things the feature must guarantee with >=2 fake MM servers:
- Unique-key isolation: the same MM post-id saved on two different servers
  produces two distinct cards (unique is (source, account_id, source_id)).
- Sync isolation: syncing server A must not touch server B's cards, and a
  broken (expired/error) server must not block a healthy one.
"""

import os

from sqlalchemy import select

from waggle.crypto import encrypt_token
from waggle.integrations import mattermost as mm_module
from waggle.models import Card, ConnectedAccount
from waggle.services import sync_service


def _secret() -> str:
    return os.environ["WAGGLE_SECRET_KEY"]


async def _seed_account(
    session, user_id: str, base_url: str, *, status: str = "ok"
) -> ConnectedAccount:
    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=base_url,
        token_encrypted=encrypt_token("placeholder-token-12345", _secret()),
        status=status,
        meta={"user_id": "mm-u", "base_url": base_url},
    )
    session.add(account)
    await session.flush()
    return account


def _mk_post(post_id: str) -> mm_module.MMPost:
    return mm_module.MMPost(
        id=post_id,
        channel_id="c1",
        user_id="u-author",
        message="hoi",
        create_at_ms=1_700_000_000_000,
        root_id=None,
        files=[],
        reply_count=0,
        update_at_ms=0,
    )


def _install_per_server_stubs(monkeypatch, flagged_by_base_url: dict[str, list[str]]) -> None:
    """Stub MattermostClient so each server returns ITS OWN flagged set,
    keyed by the client's base_url."""

    async def fake_list_flagged(self, user_id):  # type: ignore[no-untyped-def]
        # The client talks to <root>/api/v4; the map is keyed by the clean
        # server root, so strip the API suffix before the lookup.
        root = self.base_url.removesuffix("/api/v4")
        return list(flagged_by_base_url.get(root, []))

    async def fake_get_posts_bulk(self, post_ids):  # type: ignore[no-untyped-def]
        return {pid: _mk_post(pid) for pid in post_ids}

    async def fake_post_exists(self, post_id):  # type: ignore[no-untyped-def]
        return True

    async def fake_get_channel(self, channel_id, ttl=3600.0):  # type: ignore[no-untyped-def]
        return mm_module.MMChannel(
            id=channel_id, name="dev", display_name="Dev", team_id="t1", type="O"
        )

    async def fake_team(self, *a, **k):  # type: ignore[no-untyped-def]
        return "team"

    async def fake_user_short(self, user_id, ttl=3600.0):  # type: ignore[no-untyped-def]
        return mm_module.MMUserShort(id=user_id, username="u", display_name="User")

    monkeypatch.setattr(mm_module.MattermostClient, "list_flagged_post_ids", fake_list_flagged)
    monkeypatch.setattr(mm_module.MattermostClient, "get_posts_bulk", fake_get_posts_bulk)
    monkeypatch.setattr(mm_module.MattermostClient, "post_exists", fake_post_exists)
    monkeypatch.setattr(mm_module.MattermostClient, "get_channel", fake_get_channel)
    monkeypatch.setattr(mm_module.MattermostClient, "get_team_name", fake_team)
    monkeypatch.setattr(mm_module.MattermostClient, "get_my_first_team_name", fake_team)
    monkeypatch.setattr(mm_module.MattermostClient, "get_user_short", fake_user_short)


async def test_same_post_id_on_two_servers_makes_two_cards(session, user_id, monkeypatch) -> None:
    acc_a = await _seed_account(session, user_id, "https://a.example.com")
    acc_b = await _seed_account(session, user_id, "https://b.example.com")
    _install_per_server_stubs(
        monkeypatch,
        {
            "https://a.example.com": ["shared-1", "a-only"],
            "https://b.example.com": ["shared-1", "b-only"],
        },
    )

    await sync_service.sync_mattermost(session, acc_a, _secret())
    await sync_service.sync_mattermost(session, acc_b, _secret())
    await session.commit()

    cards = (await session.execute(select(Card))).scalars().all()
    assert len(cards) == 4
    by_account: dict[str, set[str]] = {}
    for c in cards:
        by_account.setdefault(c.account_id, set()).add(c.source_id)
    assert by_account[acc_a.id] == {"shared-1", "a-only"}
    assert by_account[acc_b.id] == {"shared-1", "b-only"}


async def test_sync_one_server_does_not_autocomplete_other_servers_cards(
    session, user_id, monkeypatch
) -> None:
    acc_a = await _seed_account(session, user_id, "https://a.example.com")
    acc_b = await _seed_account(session, user_id, "https://b.example.com")

    # Initial sync: both servers flag one post each.
    _install_per_server_stubs(
        monkeypatch,
        {"https://a.example.com": ["a-1"], "https://b.example.com": ["b-1"]},
    )
    await sync_service.sync_mattermost(session, acc_a, _secret())
    await sync_service.sync_mattermost(session, acc_b, _secret())
    await session.commit()

    # Server A now flags nothing (a-1 was unsaved on A). Server B unchanged.
    # Syncing A must auto-complete a-1 but MUST NOT touch b-1 (different account).
    _install_per_server_stubs(
        monkeypatch,
        {"https://a.example.com": [], "https://b.example.com": ["b-1"]},
    )
    await sync_service.sync_mattermost(session, acc_a, _secret())
    await session.commit()

    a_card = (await session.execute(select(Card).where(Card.account_id == acc_a.id))).scalar_one()
    b_card = (await session.execute(select(Card).where(Card.account_id == acc_b.id))).scalar_one()
    assert a_card.completed_at is not None  # auto-completed on its own server
    assert b_card.completed_at is None  # untouched - isolation holds


async def test_run_full_cycle_skips_broken_server_and_syncs_healthy_one(
    session, user_id, monkeypatch
) -> None:
    healthy = await _seed_account(session, user_id, "https://healthy.example.com")
    await _seed_account(session, user_id, "https://broken.example.com", status="expired")
    _install_per_server_stubs(
        monkeypatch,
        {"https://healthy.example.com": ["h-1", "h-2"]},
    )

    results = await sync_service.run_full_cycle(session, _secret())

    # Healthy server imported its posts; the expired one was skipped, not fatal.
    imported = sum(r.imported for r in results)
    assert imported == 2
    cards = (await session.execute(select(Card))).scalars().all()
    assert {c.source_id for c in cards} == {"h-1", "h-2"}
    assert all(c.account_id == healthy.id for c in cards)


async def test_run_provider_sync_aggregates_all_servers(session, user_id, monkeypatch) -> None:
    await _seed_account(session, user_id, "https://a.example.com")
    await _seed_account(session, user_id, "https://b.example.com")
    _install_per_server_stubs(
        monkeypatch,
        {
            "https://a.example.com": ["a-1", "a-2"],
            "https://b.example.com": ["b-1"],
        },
    )

    result = await sync_service.run_provider_sync(session, user_id, "mattermost", _secret())

    assert result.imported == 3
    cards = (await session.execute(select(Card))).scalars().all()
    assert {c.source_id for c in cards} == {"a-1", "a-2", "b-1"}
