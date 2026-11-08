"""The custom emoji list (`GET /api/mm/emoji/custom`), its per-account cache,
and the image proxy (`GET /api/mm/emoji/name/{name}`) that reads and teaches
that cache, against a mocked Mattermost."""

from __future__ import annotations

from collections.abc import Callable

import httpx
import pytest

import waggle.integrations.mattermost as mm_module
from tests.integration.test_mm_avatar_api import _seed_mm_account
from waggle.integrations.mattermost import MattermostClient
from waggle.models import ConnectedAccount, User
from waggle.models.base import utcnow

_EMOJI_ID = "abcdefghijklmnopqrstuvwxyz"
_PNG = b"\x89PNG\r\n\x1a\nnot-really-a-png"


class _Upstream:
    """A mocked Mattermost behind MattermostClient: records every request and
    the timeout of the client that sent it."""

    def __init__(self, handler: Callable[[httpx.Request], httpx.Response]) -> None:
        self.handler = handler
        self.requests: list[httpx.Request] = []
        self.timeouts: list[float] = []

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.handler(request)

    def paths(self) -> list[str]:
        return [req.url.path.removeprefix("/api/v4") for req in self.requests]


def _patch(monkeypatch, handler: Callable[[httpx.Request], httpx.Response]) -> _Upstream:
    upstream = _Upstream(handler)

    def _client(self, timeout: float = 30.0) -> httpx.AsyncClient:
        upstream.timeouts.append(timeout)
        return httpx.AsyncClient(
            base_url=self.base_url,
            timeout=timeout,
            transport=httpx.MockTransport(upstream._handle),
        )

    monkeypatch.setattr(MattermostClient, "_client", _client)
    return upstream


def _emoji(name: str, emoji_id: str | None = None) -> dict:
    return {"id": emoji_id or f"id{name.replace('_', '').replace('-', '')}", "name": name}


def _url(account_id) -> str:
    return f"/api/mm/emoji/custom?account_id={account_id}"


def _paged(pages: list[list[dict]]) -> Callable[[httpx.Request], httpx.Response]:
    """Serves `pages[n]` for `?page=n`, an empty page past the end."""

    def handler(request: httpx.Request) -> httpx.Response:
        page = int(request.url.params["page"])
        return httpx.Response(200, json=pages[page] if page < len(pages) else [])

    return handler


def _full_page(page: int) -> list[dict]:
    return [_emoji(f"p{page:02d}_{i:03d}") for i in range(200)]


# ---------------------------------------------------------------------------
# GET /api/mm/emoji/custom
# ---------------------------------------------------------------------------


async def test_list_pages_by_name_until_a_short_page(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    pages = [_full_page(0), _full_page(1), [_emoji("shipit"), _emoji("partyparrot")]]
    upstream = _patch(monkeypatch, _paged(pages))

    r = await logged_in_client.get(_url(acct.id))

    assert r.status_code == 200
    names = [e["name"] for e in r.json()]
    assert len(names) == 402
    assert names == sorted(names)
    assert r.json()[-2:] == [{"name": "partyparrot"}, {"name": "shipit"}]
    assert [dict(req.url.params) for req in upstream.requests] == [
        {"page": str(n), "per_page": "200", "sort": "name"} for n in range(3)
    ]
    assert upstream.paths() == ["/emoji"] * 3
    assert upstream.timeouts == [30.0]


async def test_list_stops_at_two_thousand(logged_in_client, session, user_id, monkeypatch) -> None:
    acct = await _seed_mm_account(session, user_id)
    upstream = _patch(
        monkeypatch, lambda r: httpx.Response(200, json=_full_page(int(r.url.params["page"])))
    )

    r = await logged_in_client.get(_url(acct.id))

    assert r.status_code == 200
    assert len(r.json()) == 2000
    assert len(upstream.requests) == 10


async def test_a_full_page_with_skipped_items_is_not_the_last(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    first = [*_full_page(0)[:199], {"id": "bad/id", "name": "skipped"}]
    upstream = _patch(monkeypatch, _paged([first, [_emoji("waggle")]]))

    r = await logged_in_client.get(_url(acct.id))

    assert len(r.json()) == 200
    assert {"name": "waggle"} in r.json()
    assert len(upstream.requests) == 2


async def test_a_second_list_is_served_from_the_cache(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    upstream = _patch(monkeypatch, _paged([[_emoji("partyparrot")]]))

    first = await logged_in_client.get(_url(acct.id))
    second = await logged_in_client.get(_url(acct.id))

    assert first.json() == second.json() == [{"name": "partyparrot"}]
    assert len(upstream.requests) == 1


async def test_the_cache_expires_after_ten_minutes(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    pages = [[_emoji("partyparrot")]]
    upstream = _patch(monkeypatch, _paged(pages))
    now = [1_000_000.0]
    monkeypatch.setattr(mm_module, "time", lambda: now[0])

    await logged_in_client.get(_url(acct.id))
    pages[0] = [_emoji("partyparrot"), _emoji("shipit")]
    now[0] += 599
    assert (await logged_in_client.get(_url(acct.id))).json() == [{"name": "partyparrot"}]
    now[0] += 2
    r = await logged_in_client.get(_url(acct.id))

    assert r.json() == [{"name": "partyparrot"}, {"name": "shipit"}]
    assert len(upstream.requests) == 2


async def test_custom_emoji_switched_off_is_an_empty_list_and_cached(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    upstream = _patch(monkeypatch, lambda r: httpx.Response(501, json={"message": "disabled"}))

    first = await logged_in_client.get(_url(acct.id))
    second = await logged_in_client.get(_url(acct.id))

    assert first.status_code == second.status_code == 200
    assert first.json() == second.json() == []
    assert len(upstream.requests) == 1


async def test_upstream_401_is_token_invalid_and_not_cached(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    answers = [httpx.Response(401, json={}), httpx.Response(200, json=[_emoji("shipit")])]
    upstream = _patch(monkeypatch, lambda r: answers.pop(0))

    first = await logged_in_client.get(_url(acct.id))
    second = await logged_in_client.get(_url(acct.id))

    assert first.status_code == 401
    assert first.json()["detail"] == "token invalid"
    assert second.json() == [{"name": "shipit"}]
    assert len(upstream.requests) == 2


@pytest.mark.parametrize("status", [403, 500])
async def test_upstream_failure_is_a_mattermost_error_and_not_cached(
    logged_in_client, session, user_id, monkeypatch, status
) -> None:
    acct = await _seed_mm_account(session, user_id)
    answers = [httpx.Response(status, text="boom"), httpx.Response(200, json=[_emoji("shipit")])]
    _patch(monkeypatch, lambda r: answers.pop(0))

    first = await logged_in_client.get(_url(acct.id))
    second = await logged_in_client.get(_url(acct.id))

    assert first.status_code == 502
    assert first.json()["detail"] == "mattermost error"
    assert second.json() == [{"name": "shipit"}]


async def test_a_failure_on_a_later_page_caches_nothing(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    failures = [httpx.Response(500, text="boom")]
    pages = _paged([_full_page(0), [_emoji("waggle")]])

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.params["page"] == "1" and failures:
            return failures.pop()
        return pages(request)

    _patch(monkeypatch, handler)

    first = await logged_in_client.get(_url(acct.id))
    second = await logged_in_client.get(_url(acct.id))

    assert first.status_code == 502
    assert len(second.json()) == 201


async def test_non_json_answer_is_a_mattermost_error(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch(monkeypatch, lambda r: httpx.Response(200, content=b"<html>login</html>"))

    r = await logged_in_client.get(_url(acct.id))

    assert r.status_code == 502
    assert r.json()["detail"] == "mattermost error"


async def test_transport_error_is_unreachable_and_not_cached(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if len(calls) == 1:
            raise httpx.ConnectError("refused", request=request)
        return httpx.Response(200, json=[_emoji("shipit")])

    _patch(monkeypatch, handler)

    first = await logged_in_client.get(_url(acct.id))
    second = await logged_in_client.get(_url(acct.id))

    assert first.status_code == 502
    assert first.json()["detail"] == "mattermost unreachable"
    assert second.json() == [{"name": "shipit"}]


async def test_malformed_items_are_skipped(logged_in_client, session, user_id, monkeypatch) -> None:
    acct = await _seed_mm_account(session, user_id)
    answer = [
        "partyparrot",
        None,
        {"name": "noid"},
        {"id": 42, "name": "intid"},
        {"id": _EMOJI_ID, "name": 7},
        {"id": _EMOJI_ID, "name": "has.dot"},
        {"id": _EMOJI_ID, "name": "x" * 65},
        {"id": "a" * 33, "name": "longid"},
        {"id": "bad/id", "name": "slashid"},
        {"id": _EMOJI_ID, "name": "good"},
    ]
    _patch(monkeypatch, lambda r: httpx.Response(200, json=answer))

    r = await logged_in_client.get(_url(acct.id))

    assert r.status_code == 200
    assert r.json() == [{"name": "good"}]


async def test_an_answer_that_is_not_a_list_is_empty(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    upstream = _patch(
        monkeypatch, lambda r: httpx.Response(200, json={"id": _EMOJI_ID, "name": "one"})
    )

    r = await logged_in_client.get(_url(acct.id))

    assert r.status_code == 200
    assert r.json() == []
    assert len(upstream.requests) == 1


async def test_someone_elses_account_is_404(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    other = User(
        oidc_sub="other-sub",
        email="other@example.com",
        terms_accepted_at=utcnow(),
        terms_version=1,
    )
    session.add(other)
    await session.flush()
    acct = await _seed_mm_account(session, other.id)
    upstream = _patch(monkeypatch, lambda r: httpx.Response(200, json=[_emoji("secret")]))

    r = await logged_in_client.get(_url(acct.id))

    assert r.status_code == 404
    assert r.json()["detail"] == "mattermost not linked"
    assert upstream.requests == []


async def test_an_account_not_ok_is_404(logged_in_client, session, user_id, monkeypatch) -> None:
    acct: ConnectedAccount = await _seed_mm_account(session, user_id, status="error")
    upstream = _patch(monkeypatch, lambda r: httpx.Response(200, json=[]))

    r = await logged_in_client.get(_url(acct.id))

    assert r.status_code == 404
    assert upstream.requests == []


async def test_list_requires_login(client, session, user_id) -> None:
    acct = await _seed_mm_account(session, user_id)
    r = await client.get(_url(acct.id))
    assert r.status_code == 401


# ---------------------------------------------------------------------------
# GET /api/mm/emoji/name/{name}: the error mapping through MattermostClient
# ---------------------------------------------------------------------------


def _two_hops(meta: httpx.Response, image: httpx.Response):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/emoji/name/partyparrot"):
            return meta
        if request.url.path.endswith(f"/emoji/{_EMOJI_ID}/image"):
            return image
        return httpx.Response(418)

    return handler


def _meta_ok() -> httpx.Response:
    return httpx.Response(200, json={"id": _EMOJI_ID, "name": "partyparrot"})


def _image_ok() -> httpx.Response:
    return httpx.Response(200, content=_PNG, headers={"content-type": "image/png"})


async def test_image_uses_the_short_timeout_on_both_hops(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    upstream = _patch(monkeypatch, _two_hops(_meta_ok(), _image_ok()))

    r = await logged_in_client.get(f"/api/mm/emoji/name/partyparrot?account_id={acct.id}")

    assert r.status_code == 200
    assert r.content == _PNG
    assert upstream.timeouts == [15.0]
    assert [req.url.path for req in upstream.requests] == [
        "/api/v4/emoji/name/partyparrot",
        f"/api/v4/emoji/{_EMOJI_ID}/image",
    ]


async def test_image_without_a_content_type_is_served_as_png(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch(monkeypatch, _two_hops(_meta_ok(), httpx.Response(200, content=_PNG)))

    r = await logged_in_client.get(f"/api/mm/emoji/name/partyparrot?account_id={acct.id}")

    assert r.status_code == 200
    assert r.content == _PNG
    assert r.headers["content-type"] == "image/png"


@pytest.mark.parametrize(
    ("meta", "image"),
    [
        (httpx.Response(501, json={}), _image_ok()),
        (_meta_ok(), httpx.Response(501, json={})),
    ],
    ids=["lookup", "image"],
)
async def test_image_with_custom_emoji_switched_off_is_404(
    logged_in_client, session, user_id, monkeypatch, meta, image
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch(monkeypatch, _two_hops(meta, image))

    r = await logged_in_client.get(f"/api/mm/emoji/name/partyparrot?account_id={acct.id}")

    assert r.status_code == 404
    assert r.json()["detail"] == "emoji not found"


@pytest.mark.parametrize(
    ("meta", "image"),
    [
        (httpx.Response(500, text="boom"), _image_ok()),
        (_meta_ok(), httpx.Response(500, text="boom")),
        (httpx.Response(403, json={}), _image_ok()),
    ],
    ids=["lookup-500", "image-500", "lookup-403"],
)
async def test_image_upstream_failure_is_a_mattermost_error(
    logged_in_client, session, user_id, monkeypatch, meta, image
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch(monkeypatch, _two_hops(meta, image))

    r = await logged_in_client.get(f"/api/mm/emoji/name/partyparrot?account_id={acct.id}")

    assert r.status_code == 502
    assert r.json()["detail"] == "mattermost error"


async def test_image_transport_error_is_unreachable(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    _patch(monkeypatch, handler)

    r = await logged_in_client.get(f"/api/mm/emoji/name/partyparrot?account_id={acct.id}")

    assert r.status_code == 502
    assert r.json()["detail"] == "mattermost unreachable"


async def test_image_lookup_with_a_non_dict_body_is_404(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    _patch(monkeypatch, _two_hops(httpx.Response(200, json=[_EMOJI_ID]), _image_ok()))

    r = await logged_in_client.get(f"/api/mm/emoji/name/partyparrot?account_id={acct.id}")

    assert r.status_code == 404


async def test_image_lookup_with_an_unsafe_id_never_fetches_it(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    upstream = _patch(
        monkeypatch,
        _two_hops(httpx.Response(200, json={"id": "../../users/me"}), _image_ok()),
    )

    r = await logged_in_client.get(f"/api/mm/emoji/name/partyparrot?account_id={acct.id}")

    assert r.status_code == 404
    assert len(upstream.requests) == 1


# ---------------------------------------------------------------------------
# The image proxy and the cached list
# ---------------------------------------------------------------------------

_NEW_ID = "zyxwvutsrqponmlkjihgfedcba"


def _server(
    emoji: dict[str, str], *, image_ids: set[str] | None = None
) -> Callable[[httpx.Request], httpx.Response]:
    """A server with `emoji` (name -> id) whose images exist for `image_ids`,
    every listed id by default."""

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/api/v4")
        if path == "/emoji":
            return httpx.Response(200, json=[_emoji(n, i) for n, i in sorted(emoji.items())])
        if path.startswith("/emoji/name/"):
            name = path.removeprefix("/emoji/name/")
            if name not in emoji:
                return httpx.Response(404, json={})
            return httpx.Response(200, json=_emoji(name, emoji[name]))
        emoji_id = path.removeprefix("/emoji/").removesuffix("/image")
        if emoji_id in (image_ids if image_ids is not None else set(emoji.values())):
            return _image_ok()
        return httpx.Response(404, json={})

    return handler


def _image_url(acct, name: str = "partyparrot") -> str:
    return f"/api/mm/emoji/name/{name}?account_id={acct.id}"


async def test_image_of_a_listed_emoji_takes_one_hop(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    upstream = _patch(monkeypatch, _server({"partyparrot": _EMOJI_ID}))
    await logged_in_client.get(_url(acct.id))

    r = await logged_in_client.get(_image_url(acct))

    assert r.status_code == 200
    assert r.content == _PNG
    assert upstream.paths() == ["/emoji", f"/emoji/{_EMOJI_ID}/image"]
    assert upstream.timeouts == [30.0, 15.0]


async def test_an_emoji_the_proxy_resolves_joins_the_cached_list(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    emoji = {"shipit": "idshipit"}
    upstream = _patch(monkeypatch, _server(emoji))
    await logged_in_client.get(_url(acct.id))
    emoji["partyparrot"] = _EMOJI_ID

    image = await logged_in_client.get(_image_url(acct))
    listed = await logged_in_client.get(_url(acct.id))
    again = await logged_in_client.get(_image_url(acct))

    assert image.status_code == again.status_code == 200
    assert listed.json() == [{"name": "partyparrot"}, {"name": "shipit"}]
    assert upstream.paths() == [
        "/emoji",
        "/emoji/name/partyparrot",
        f"/emoji/{_EMOJI_ID}/image",
        f"/emoji/{_EMOJI_ID}/image",
    ]


async def test_the_proxy_does_not_start_a_list_of_its_own(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    upstream = _patch(monkeypatch, _server({"partyparrot": _EMOJI_ID, "shipit": "idshipit"}))

    await logged_in_client.get(_image_url(acct))
    listed = await logged_in_client.get(_url(acct.id))

    assert listed.json() == [{"name": "partyparrot"}, {"name": "shipit"}]
    assert upstream.paths()[-1] == "/emoji"


async def test_an_unknown_name_is_not_learned(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    upstream = _patch(monkeypatch, _server({"shipit": "idshipit"}))
    await logged_in_client.get(_url(acct.id))

    r = await logged_in_client.get(_image_url(acct, "nope"))
    listed = await logged_in_client.get(_url(acct.id))

    assert r.status_code == 404
    assert listed.json() == [{"name": "shipit"}]
    assert upstream.paths() == ["/emoji", "/emoji/name/nope"]


async def test_a_stale_cached_id_falls_back_to_the_name_once(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    emoji = {"partyparrot": _EMOJI_ID}
    upstream = _patch(monkeypatch, _server(emoji, image_ids={_NEW_ID}))
    await logged_in_client.get(_url(acct.id))
    # Deleted and re-added under the same name: a new id.
    emoji["partyparrot"] = _NEW_ID

    first = await logged_in_client.get(_image_url(acct))
    second = await logged_in_client.get(_image_url(acct))

    assert first.status_code == second.status_code == 200
    assert upstream.paths() == [
        "/emoji",
        f"/emoji/{_EMOJI_ID}/image",
        "/emoji/name/partyparrot",
        f"/emoji/{_NEW_ID}/image",
        f"/emoji/{_NEW_ID}/image",
    ]


async def test_a_stale_cached_id_of_a_deleted_emoji_is_dropped(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    emoji = {"partyparrot": _EMOJI_ID, "shipit": "idshipit"}
    upstream = _patch(monkeypatch, _server(emoji, image_ids={"idshipit"}))
    await logged_in_client.get(_url(acct.id))
    del emoji["partyparrot"]

    r = await logged_in_client.get(_image_url(acct))
    listed = await logged_in_client.get(_url(acct.id))

    assert r.status_code == 404
    assert listed.json() == [{"name": "shipit"}]
    assert upstream.paths() == ["/emoji", f"/emoji/{_EMOJI_ID}/image", "/emoji/name/partyparrot"]


async def test_a_401_on_the_cached_id_is_token_invalid(
    logged_in_client, session, user_id, monkeypatch
) -> None:
    acct = await _seed_mm_account(session, user_id)
    listed = [httpx.Response(200, json=[_emoji("partyparrot", _EMOJI_ID)])]
    upstream = _patch(
        monkeypatch, lambda r: listed.pop() if listed else httpx.Response(401, json={})
    )
    await logged_in_client.get(_url(acct.id))

    r = await logged_in_client.get(_image_url(acct))

    assert r.status_code == 401
    assert upstream.paths() == ["/emoji", f"/emoji/{_EMOJI_ID}/image"]
