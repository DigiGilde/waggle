"""Operator probe: what the proxy chain in front of this pod looks like.

Temporary measurement scaffolding, removed again by the follow-up that sets
`WAGGLE_FORWARDED_ALLOW_IPS`. On by default because the image pins
`WAGGLE_ENVIRONMENT=production` and the staging deployment runs that same
image, so no environment check could tell the deployment to read apart from
the real one. `WAGGLE_REQUEST_META_PROBE=0` takes it out, and the route is then
absent (404) rather than forbidden - the same posture as `POST /api/auth/login`
under synthetic auth.

It describes the caller's own request and nothing else: no stored data, no
other users, no secrets. Every field is named one by one rather than dumped
from the headers or the settings object, so nothing added later leaks through
here by accident.

Why it exists: `deps._ip_hash` stamps the audit trail's origin from
`request.client.host`, which uvicorn rewrites from `X-Forwarded-For` only when
the socket peer falls inside `--forwarded-allow-ips`. Trust too little and
every row carries the ingress address, identical for everyone and with nothing
to notice it by; trust too much and a client can dictate its own origin. The
correct value for the ZAD router is not established, and this endpoint is how
an operator measures it. Procedure: docs/security.md, "Deriving the
trusted-proxy configuration".
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field

from ..config import Settings
from ..models import User
from .auth import limiter
from .deps import require_user, settings_dep
from .rate_limits import RATE_LIMITED

router = APIRouter(prefix="/diagnostics", tags=["diagnostics"])


class RequestMetaResponse(BaseModel):
    """The proxy chain as this pod sees it, for the caller's own request."""

    client_ip: str | None = Field(
        description=(
            "request.client.host: the address uvicorn presents as the peer, and "
            "therefore the value the audit trail hashes. uvicorn replaces it in "
            "place from X-Forwarded-For when the socket peer is trusted, so the "
            "original socket peer is not recoverable from inside the app - read "
            "it against x_forwarded_for_chain instead."
        ),
    )
    client_port: int | None = Field(
        description=(
            "Peer port. 0 when uvicorn took the client from X-Forwarded-For and "
            "that entry carried no port, which is the usual case."
        ),
    )
    x_forwarded_for: str | None = Field(
        description="Raw header value, every hop in order, or null when absent.",
    )
    x_forwarded_for_chain: list[str] = Field(
        description="The same chain split and trimmed, so the hops can be counted.",
    )
    x_forwarded_proto: str | None = None
    x_forwarded_host: str | None = None
    x_real_ip: str | None = None
    forwarded_allow_ips: str = Field(
        description=(
            "Effective WAGGLE_FORWARDED_ALLOW_IPS, which the container entrypoint "
            "passes to uvicorn as --forwarded-allow-ips. Needed to read the rest."
        ),
    )


@router.get("/request-meta", responses=RATE_LIMITED)
@limiter.limit("30/minute")
async def request_meta(
    request: Request,
    response: Response,
    _user: Annotated[User, Depends(require_user)],
    settings: Annotated[Settings, Depends(settings_dep)],
) -> RequestMetaResponse:
    """The proxy chain this very request arrived through.

    An operator's measurement, not part of the client API: nothing in Waggle
    calls it. It exists to establish `--forwarded-allow-ips` for a deployment,
    because the address the audit trail stamps on its rows is only as good as
    that setting. See docs/security.md, "Deriving the trusted-proxy
    configuration".

    Present unless `WAGGLE_REQUEST_META_PROBE=0` takes it out, in which case it
    is absent (404) rather than forbidden. It describes the caller's own
    request and nothing else, and is never cached.

    Rate limit: 30/minute.
    """
    raw_xff = request.headers.get("x-forwarded-for")
    response.headers["Cache-Control"] = "no-store"
    return RequestMetaResponse(
        client_ip=request.client.host if request.client else None,
        client_port=request.client.port if request.client else None,
        x_forwarded_for=raw_xff,
        x_forwarded_for_chain=[hop.strip() for hop in raw_xff.split(",")] if raw_xff else [],
        x_forwarded_proto=request.headers.get("x-forwarded-proto"),
        x_forwarded_host=request.headers.get("x-forwarded-host"),
        x_real_ip=request.headers.get("x-real-ip"),
        forwarded_allow_ips=settings.forwarded_allow_ips,
    )
