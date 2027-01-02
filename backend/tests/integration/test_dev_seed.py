"""Tests for devtools.dev_seed: guards, happy-path, idempotency, isolation."""

import pytest

from devtools.dev_seed import _assert_safe_target, _seed_into
from devtools.mattermost_dev import (
    CONTEXT_VARIANTS,
    TIMELINE_CHANNEL_ID,
    DevMockMattermostClient,
    dev_channels,
    variant_post_id,
)
from waggle.config import DEV_SYNTHETIC_OIDC_SUB
from waggle.mm_ids import MM_ID_RE
from waggle.models import Card, ConnectedAccount, OutgoingPost, User
from waggle.models.base import utcnow
from waggle.models.outgoing_post import OutgoingState


class _FakeSettings:
    def __init__(self, environment: str, dev_synthetic_auth: bool, database_url: str):
        self.environment = environment
        self.dev_synthetic_auth = dev_synthetic_auth
        self.database_url = database_url


def _settings(
    *,
    environment: str = "development",
    flag: bool = True,
    db_url: str = "postgresql+asyncpg://waggle:waggle@localhost:5432/waggle",
) -> _FakeSettings:
    return _FakeSettings(environment=environment, dev_synthetic_auth=flag, database_url=db_url)


def test_guard_refuses_production_env():
    with pytest.raises(SystemExit):
        _assert_safe_target(_settings(environment="production"))


def test_guard_refuses_production_in_db_url():
    with pytest.raises(SystemExit):
        _assert_safe_target(
            _settings(db_url="postgresql+asyncpg://user:pw@localhost/production-waggle")
        )


def test_guard_refuses_remote_postgres_host():
    with pytest.raises(SystemExit):
        _assert_safe_target(_settings(db_url="postgresql+asyncpg://user:pw@db.example.com/waggle"))


def test_guard_refuses_when_neither_dev_nor_flag():
    with pytest.raises(SystemExit):
        _assert_safe_target(_settings(environment="test", flag=False))


def test_guard_refuses_sqlite():
    with pytest.raises(SystemExit):
        _assert_safe_target(_settings(db_url="sqlite+aiosqlite:///:memory:"))


def test_guard_allows_localhost_postgres():
    _assert_safe_target(
        _settings(db_url="postgresql+asyncpg://waggle:waggle@localhost:5432/waggle")
    )


def test_guard_allows_127_0_0_1_postgres():
    _assert_safe_target(
        _settings(db_url="postgresql+asyncpg://waggle:waggle@127.0.0.1:5432/waggle")
    )


def test_guard_refuses_unknown_scheme():
    with pytest.raises(SystemExit):
        _assert_safe_target(_settings(db_url="mysql+aiomysql://localhost/waggle"))


async def test_seed_into_happy_path(session):
    counts = await _seed_into(session)
    assert counts["reading_list"] >= 80
    assert counts["todo"] >= 30
    assert counts["accounts"] == 1

    from sqlalchemy.future import select

    accounts = (
        (
            await session.execute(
                select(ConnectedAccount).join(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB)
            )
        )
        .scalars()
        .all()
    )
    assert len(accounts) == 1
    assert accounts[0].provider == "mattermost"

    posts = (
        (
            await session.execute(
                select(OutgoingPost)
                .join(User, OutgoingPost.user_id == User.id)
                .where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB)
            )
        )
        .scalars()
        .all()
    )
    states = {p.state for p in posts}
    assert OutgoingState.SCHEDULED in states
    assert OutgoingState.SENDING in states
    assert OutgoingState.FAILED in states
    assert OutgoingState.CANCELLED in states


async def _primary_cards(session) -> list[Card]:
    from sqlalchemy.future import select

    user = (
        await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one()
    return list(
        (await session.execute(select(Card).where(Card.user_id == user.id))).scalars().all()
    )


def _variant_cards(cards: list[Card]) -> dict[str, Card]:
    by_post = {c.source_data["post_id"]: c for c in cards}
    slugs = {variant_post_id(slug): slug for slug in CONTEXT_VARIANTS}
    return {slug: by_post[pid] for pid, slug in slugs.items() if pid in by_post}


async def test_seed_into_adds_reply_cards_for_the_is_reply_branch(session):
    """CardDetailsModal's isReply branch needs cards with thread_root_id set:
    one plain reply for the thread-centring case, plus the channel-context
    variants that are saved on a reply. Every other card leaves it None."""
    await _seed_into(session)
    cards = await _primary_cards(session)

    replies = [c for c in cards if c.source_data.get("thread_root_id")]
    variants = _variant_cards(cards)
    plain = [c for c in replies if c not in variants.values()]

    assert len(plain) == 1
    assert plain[0].track == "todo"
    assert {slug for slug, c in variants.items() if c in replies} == {
        slug for slug, (_, saved_pos) in CONTEXT_VARIANTS.items() if saved_pos
    }


async def test_seed_into_adds_one_card_per_channel_context_variant(session):
    await _seed_into(session)
    variants = _variant_cards(await _primary_cards(session))

    assert set(variants) == set(CONTEXT_VARIANTS)
    assert all(c.track == "todo" for c in variants.values())
    # contextAvailable is Boolean(channel_id): without one there is no panel to try.
    assert all(c.source_data["channel_id"] for c in variants.values())


# --- Cards spread across channels ---------------------------------------------
#
# A card pinned to one channel_id is what the Postvak (grouped per channel and
# per thread) cannot demonstrate with more than one row - see the module
# docstring commit this fixes.


async def test_seed_into_spreads_cards_across_more_than_one_channel(session):
    await _seed_into(session)
    cards = await _primary_cards(session)
    variants = _variant_cards(cards).values()
    non_special = [
        c for c in cards if c not in variants and c.source_data.get("thread_root_id") is None
    ]

    channel_ids = {c.source_data["channel_id"] for c in non_special}
    assert len(channel_ids) > 1
    # Every channel used is one the mock actually knows, or the card's window
    # would 404 against a channel the mock cannot serve.
    known = {c.id for c in dev_channels()}
    assert channel_ids <= known


async def test_a_spread_cards_post_id_resolves_to_its_own_channel_in_the_mock(session):
    """The mock must serve get_post/get_thread for a card's channel, not
    always Town Square, or mm_context_thread's expect_channel_id check 400s
    on every card outside Town Square."""
    await _seed_into(session)
    cards = await _primary_cards(session)
    non_town_square = [
        c
        for c in cards
        if c.source_data.get("channel_id")
        and c.source_data["channel_id"] != TIMELINE_CHANNEL_ID
        and c.source_data.get("thread_root_id") is None
    ]
    assert non_town_square

    client = DevMockMattermostClient()
    card = non_town_square[0]
    post = await client.get_post(card.source_data["post_id"])
    assert post["channel_id"] == card.source_data["channel_id"]

    thread = await client.get_thread(card.source_data["post_id"])
    assert all(p["channel_id"] == card.source_data["channel_id"] for p in thread["posts"].values())


async def test_a_seeded_card_names_one_post_in_mattermosts_own_id_shape(session):
    """A card's content is fetched by source_id and its window by the post_id
    in source_data: two ids made one card show two messages. The thread and
    channel endpoints refuse an id that Mattermost could not have made."""
    await _seed_into(session)
    cards = await _primary_cards(session)

    assert cards
    for c in cards:
        assert c.source_id == c.source_data["post_id"]
        assert MM_ID_RE.match(c.source_id)
        root = c.source_data["thread_root_id"]
        assert root is None or MM_ID_RE.match(root)
    assert len({c.source_id for c in cards}) == len(cards)


async def test_a_seeded_cards_content_comes_from_the_channel_it_names(session):
    await _seed_into(session)
    cards = await _primary_cards(session)

    posts = await DevMockMattermostClient().get_posts_bulk([c.source_id for c in cards])

    assert {c.source_id: posts[c.source_id].channel_id for c in cards} == {
        c.source_id: c.source_data["channel_id"] for c in cards
    }


async def test_the_reply_card_and_variant_cards_stay_pinned_to_town_square(session):
    """Their thread mechanics only work rooted on Town Square's neighbour
    post (see DevMockMattermostClient._thread_shape); spreading them across
    channels would break the very thing they exist to demonstrate."""
    await _seed_into(session)
    cards = await _primary_cards(session)

    variants = _variant_cards(cards)
    plain_reply = [
        c for c in cards if c.source_data.get("thread_root_id") and c not in variants.values()
    ]

    assert plain_reply
    assert all(c.source_data["channel_id"] == TIMELINE_CHANNEL_ID for c in plain_reply)
    assert all(c.source_data["channel_id"] == TIMELINE_CHANNEL_ID for c in variants.values())


@pytest.mark.parametrize("slug", list(CONTEXT_VARIANTS))
async def test_a_variant_cards_text_names_the_thread_the_mock_serves(session, slug):
    """The card labels its own case, so a count in the text that the panel does
    not draw is worse than no test data: the tester trusts the label."""
    await _seed_into(session)
    card = _variant_cards(await _primary_cards(session))[slug]
    sd = card.source_data

    client = DevMockMattermostClient(sd.get("thread_root_id"))
    thread = await client.get_thread(sd["post_id"])
    replies = [pid for pid in thread["order"] if pid != thread["order"][0]]
    folded = len([pid for pid in replies if pid != sd["post_id"]])
    # The card is refs-only, so its text comes from the mock - the same place
    # the panel below it comes from.
    message = (await client.get_post(sd["post_id"]))["message"]

    assert message.startswith("**Variant ")
    if folded:
        noun = "antwoord" if folded == 1 else "antwoorden"
        assert f"{folded} " in message
        assert noun in message
    else:
        assert "geen rij" in message or "geen thread" in message


async def test_seed_into_idempotent(session):
    counts1 = await _seed_into(session)
    await session.commit()

    from sqlalchemy.future import select

    user_before = (
        await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one()
    uid_before = user_before.id

    counts2 = await _seed_into(session)
    await session.commit()

    user_after = (
        await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one()
    assert user_after.id == uid_before

    assert counts1["reading_list"] == counts2["reading_list"]
    assert counts1["todo"] == counts2["todo"]


async def test_seed_into_leaves_other_user_untouched(session):
    from sqlalchemy.future import select

    other = User(
        oidc_sub="other-user-isolated",
        email="other@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(other)
    await session.flush()

    other_card = Card(
        user_id=other.id,
        source="mattermost",
        source_id="other-card-001",
        track="todo",
        position=100,
        source_data={"message": "other user card"},
    )
    session.add(other_card)
    await session.flush()

    await _seed_into(session)
    await session.commit()

    surviving = (
        (await session.execute(select(Card).where(Card.user_id == other.id))).scalars().all()
    )
    assert len(surviving) == 1
    assert surviving[0].source_id == "other-card-001"


def test_dev_seed_not_a_waggle_module():
    """dev_seed must NOT be importable from the production `waggle` package
    (it is excluded from the container image); it lives in `devtools`."""
    import importlib

    with pytest.raises(ModuleNotFoundError):
        importlib.import_module("waggle.dev_seed")
    assert importlib.import_module("devtools.dev_seed") is not None


def test_dev_seed_main_entrypoint(monkeypatch):
    """`python -m devtools.dev_seed` -> _main() wraps _dev_seed_async in asyncio.run()."""
    import devtools.dev_seed as ds_module

    called: dict = {}

    async def stub() -> None:
        called["ran"] = True

    monkeypatch.setattr(ds_module, "_dev_seed_async", stub)

    ds_module._main()
    assert called.get("ran") is True


def test_guard_refuses_production_db_url_via_env(monkeypatch):
    """_assert_safe_target refuses a URL containing 'production' in the db path."""
    s = _settings(db_url="postgresql+asyncpg://waggle:waggle@localhost:5432/production-db")
    with pytest.raises(SystemExit):
        _assert_safe_target(s)


async def test_dev_seed_async_happy_path(monkeypatch, session, capsys):
    """_dev_seed_async calls _assert_safe_target + _seed_into + print.

    Patches session_scope in the dev_seed module to inject the test session
    so no second event loop is opened (asyncio.run would conflict).
    """
    from contextlib import asynccontextmanager

    import devtools.dev_seed as ds_module

    @asynccontextmanager
    async def _fake_scope():
        yield session
        await session.commit()

    monkeypatch.setattr(ds_module, "_assert_safe_target", lambda s: None)
    monkeypatch.setattr(ds_module, "session_scope", _fake_scope)

    await ds_module._dev_seed_async()
    assert "Dev seed complete" in capsys.readouterr().out


def test_main_exits_cleanly_on_guard_refusal(monkeypatch):
    """`python -m devtools.dev_seed` against a refused target must exit cleanly
    (SystemExit, code preserved) - not surface the guard's refusal as an
    unhandled traceback."""
    import devtools.dev_seed as ds_module

    monkeypatch.setattr(ds_module, "get_settings", lambda: _settings(environment="production"))

    with pytest.raises(SystemExit) as exc:
        ds_module._main()
    assert exc.value.code == 1
