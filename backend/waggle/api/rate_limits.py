"""The 429 half of the rate-limit contract.

The limits themselves stay on `@limiter.limit` in the routers. What lives here
is the response a client gets once it hits one, declared so it ends up in the
OpenAPI document instead of only in prose.

The shape below is measured against this app, not taken from slowapi's
documentation: `main.py` hands `RateLimitExceeded` to slowapi's
`_rate_limit_exceeded_handler`, which answers 429 `application/json` with
`{"error": "Rate limit exceeded: 60 per 1 minute"}` - including under
`/api/me`, which is otherwise problem+json.

The timing headers come from `make_rate_limit_headers_middleware`, not from
slowapi's own `headers_enabled` (middleware.py says why). They ride along on
every response from a limited route, not only on a refusal, which is what lets
a client slow down before it gets here. Only the 429's copies are declared
below: a `responses` entry describes one status code, and adding a 200 entry
per route to carry three headers would cost more than it tells anyone.

`tests/integration/test_rate_limit_headers.py` asserts the headers are really
sent, on both paths. Nothing else would: the declaration below is a promise the
document makes, not a thing FastAPI checks.
"""

from typing import Any

from pydantic import BaseModel, Field


class RateLimitExceededResponse(BaseModel):
    """Body of a 429, as slowapi writes it."""

    error: str = Field(
        description="The limit that was hit, in `limits` notation.",
        examples=["Rate limit exceeded: 60 per 1 minute"],
    )


_INTEGER = {"type": "integer"}

RATE_LIMITED: dict[int | str, dict[str, Any]] = {
    429: {
        "model": RateLimitExceededResponse,
        "description": (
            "Too many requests. The budget is counted per authenticated user, "
            "and per client IP for a request that carries no session cookie. "
            "Wait `Retry-After` seconds before retrying. Every response from a "
            "rate-limited operation carries `X-RateLimit-Remaining`, so a "
            "client can slow down before it arrives here."
        ),
        "headers": {
            "Retry-After": {
                "description": "Seconds to wait before retrying.",
                "schema": _INTEGER,
            },
            "X-RateLimit-Limit": {
                "description": "Requests allowed in one window.",
                "schema": _INTEGER,
            },
            "X-RateLimit-Remaining": {
                "description": "Requests left in the current window.",
                "schema": _INTEGER,
            },
            "X-RateLimit-Reset": {
                "description": "Unix timestamp at which the window resets.",
                "schema": _INTEGER,
            },
        },
    }
}
