"""The 429 half of the rate-limit contract.

The limits themselves stay on `@limiter.limit` in the routers. What lives here
is the response a client gets once it hits one, declared so it ends up in the
OpenAPI document instead of only in prose.

The shape below is measured against this app, not taken from slowapi's
documentation: `main.py` hands `RateLimitExceeded` to slowapi's
`_rate_limit_exceeded_handler`, which answers 429 `application/json` with
`{"error": "Rate limit exceeded: 60 per 1 minute"}` - including under
`/api/me`, which is otherwise problem+json. It injects `Retry-After` and the
`X-RateLimit-*` headers only when the Limiter runs with `headers_enabled=True`,
and this one does not, so a refused request carries no timing header at all.
Hence the description points a client at the window in the body instead of at
a header that is not there.
"""

from typing import Any

from pydantic import BaseModel, Field


class RateLimitExceededResponse(BaseModel):
    """Body of a 429, as slowapi writes it."""

    error: str = Field(
        description="The limit that was hit, in `limits` notation.",
        examples=["Rate limit exceeded: 60 per 1 minute"],
    )


RATE_LIMITED: dict[int | str, dict[str, Any]] = {
    429: {
        "model": RateLimitExceededResponse,
        "description": (
            "Too many requests. The budget is counted per authenticated user, "
            "and per client IP for a request that carries no session cookie. "
            "No `Retry-After` header is sent: the window named in the body "
            "(for example `60 per 1 minute`) is what a client should wait out "
            "before retrying."
        ),
    }
}
