"""Every rate-limited route must publish its 429.

The set of limited routes is read back out of slowapi rather than retyped
here, so a new `@limiter.limit` that forgets `responses=RATE_LIMITED` fails
this file instead of shipping an undocumented refusal.
"""

from typing import Any, NamedTuple

import pytest
from fastapi import routing
from slowapi.wrappers import Limit

from tests.conftest import app_with_every_optional_router
from waggle.api import auth as auth_api
from waggle.api.rate_limits import RATE_LIMITED


class LimitedOperation(NamedTuple):
    path: str
    method: str
    operation: dict[str, Any]
    limits: list[str]


def _render_limit(limit: Limit) -> str:
    """`RateLimitItem` -> the "30/hour" spelling the docstrings use."""
    item = limit.limit
    unit = item.GRANULARITY.name
    if item.multiples and item.multiples > 1:
        unit = f"{item.multiples} {unit}s"
    return f"{item.amount}/{unit}"


def _limited_operations() -> list[LimitedOperation]:
    """Every limited route, paired with what the OpenAPI document says about it.

    FastAPI 0.141 defers `include_router`, so `app.routes` holds router
    placeholders rather than the routes themselves; `iter_route_contexts` is
    what flattens them back out.
    """
    app = app_with_every_optional_router()
    limiter = auth_api.limiter
    assert not limiter._dynamic_route_limits, (
        "a callable @limiter.limit has no fixed number to check; declare its "
        "429 by hand and teach this test about it"
    )

    spec = app.openapi()
    found: list[LimitedOperation] = []
    seen: set[str] = set()
    for ctx in routing.iter_route_contexts(app.routes):
        endpoint = getattr(ctx, "endpoint", None)
        if endpoint is None:
            continue
        name = f"{endpoint.__module__}.{endpoint.__name__}"
        limits = limiter._route_limits.get(name)
        if not limits:
            continue
        seen.add(name)
        assert ctx.include_in_schema, f"{name} is rate-limited but hidden from the docs"
        rendered = [_render_limit(limit) for limit in limits]
        for method in sorted(set(ctx.methods) - {"HEAD", "OPTIONS"}):
            found.append(
                LimitedOperation(
                    ctx.path,
                    method,
                    spec["paths"][ctx.path][method.lower()],
                    rendered,
                )
            )
    missing = set(limiter._route_limits) - seen
    assert not missing, f"limited endpoints absent from the app: {sorted(missing)}"
    return found


_OPERATIONS = _limited_operations()
_IDS = [f"{op.method} {op.path}" for op in _OPERATIONS]


def test_the_inventory_is_not_empty() -> None:
    """Guards the guard: an empty inventory makes every check below vacuous.

    Counted against the limiter rather than against a literal, so a new
    limited route is checked by the tests below instead of failing here.
    """
    assert len(_OPERATIONS) == len(auth_api.limiter._route_limits) > 0


@pytest.mark.parametrize("op", _OPERATIONS, ids=_IDS)
def test_limited_route_declares_429(op: LimitedOperation) -> None:
    assert "429" in op.operation["responses"], (
        f"{op.method} {op.path} is rate-limited but declares no 429; "
        "pass responses=RATE_LIMITED to the route decorator"
    )
    declared = op.operation["responses"]["429"]
    assert declared["description"] == RATE_LIMITED[429]["description"]
    assert (
        declared["content"]["application/json"]["schema"]["$ref"]
        == "#/components/schemas/RateLimitExceededResponse"
    )


@pytest.mark.parametrize("op", _OPERATIONS, ids=_IDS)
def test_limited_route_names_its_limit_in_prose(op: LimitedOperation) -> None:
    """The 429 is the contract, the number is the context. Checking the prose
    against the configured limit keeps the two from drifting apart."""
    # Joined: a docstring may wrap between "Rate limit:" and the number.
    description = " ".join(op.operation.get("description", "").split())
    for rendered in op.limits:
        assert f"Rate limit: {rendered}" in description, (
            f"{op.method} {op.path} enforces {rendered} but its description "
            f"does not say so: {description!r}"
        )


async def test_refused_request_matches_the_declaration(logged_in_client) -> None:
    """What the document promises is what the server sends, measured."""
    refused = None
    for _ in range(65):
        response = await logged_in_client.post(
            "/api/mm/mention-candidates",
            json={
                "account_id": "00000000-0000-0000-0000-000000000001",
                "channel_id": "abc",
            },
        )
        if response.status_code == 429:
            refused = response
            break
    assert refused is not None, "the 60/minute limit did not fire"
    assert refused.headers["content-type"] == "application/json"
    assert refused.json() == {"error": "Rate limit exceeded: 60 per 1 minute"}
    # The headers the 429 declares are the headers it sends. What they mean and
    # where they come from is test_rate_limit_headers.py's subject.
    declared = RATE_LIMITED[429]["headers"]
    for name in declared:
        assert name.lower() in refused.headers, dict(refused.headers)
