"""One place that writes, clears and reads the post-auth session cookie.

`__Host-` is honoured only when every Set-Cookie for that name has `Secure`,
`Path=/` and no `Domain`; `delete_cookie` defaults `secure=False`, so a clear
built by hand leaves the user logged in.
"""

from __future__ import annotations

from fastapi import Request, Response

from ..config import Settings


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
