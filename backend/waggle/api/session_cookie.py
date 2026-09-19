"""One place that writes, clears and reads the post-auth session cookie.

`__Host-` is honoured only when every Set-Cookie for that name has `Secure`,
`Path=/` and no `Domain`; `delete_cookie` defaults `secure=False`, so a clear
built by hand leaves the user logged in.
"""

from __future__ import annotations

from fastapi import Request, Response
from fastapi.security import APIKeyCookie

from ..config import Settings

SESSION_SCHEME_NAME = "SessionCookie"

# Declaration only: `auto_error=False` keeps the scheme from raising, so the
# dependencies keep their own 401 shapes and read the value below.
session_cookie_scheme = APIKeyCookie(
    name=Settings.model_fields["cookie_name_base"].default,
    scheme_name=SESSION_SCHEME_NAME,
    auto_error=False,
    description=(
        "Signed by this server and issued by the OIDC login flow. A client "
        "obtains it by walking a browser through `GET /api/auth/login`; there "
        "is no token endpoint and no API key."
    ),
)


def describe_session_cookie(settings: Settings) -> None:
    """Point the security scheme at the cookie this deployment really sets.

    Routes bind the scheme at import time, before any Settings exist, while the
    name carries `__Host-` only in production. Only the document reads it.
    """
    session_cookie_scheme.model.name = settings.cookie_name


def set_session_cookie(response: Response, settings: Settings, value: str) -> None:
    response.set_cookie(
        key=settings.cookie_name,
        value=value,
        max_age=settings.cookie_max_age,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )


def clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=settings.cookie_name,
        path="/",
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
    )


def read_session_cookie(request: Request, settings: Settings) -> str | None:
    return request.cookies.get(settings.cookie_name)
