"""Auth helpers: session-cookie sign/verify."""

from datetime import datetime

from itsdangerous import BadSignature, SignatureExpired, TimedSerializer

from .crypto import cookie_signing_key

SESSION_SALT = "waggle-session"


class InvalidSessionError(Exception):
    pass


class ExpiredSessionError(InvalidSessionError):
    pass


def _serializer(
    secret: str | bytes,
    secret_legacy: str | bytes | None = None,
) -> TimedSerializer[str]:
    """Build a TimedSerializer; supports key-rotation via secret_legacy.

    itsdangerous accepts a list of secrets natively: the first is used for
    signing, all are tried for verification.
    """
    keys: list[bytes] | bytes = cookie_signing_key(secret)
    if secret_legacy:
        keys = [cookie_signing_key(secret), cookie_signing_key(secret_legacy)]
    return TimedSerializer[str](keys, salt=SESSION_SALT)


def sign_session(
    secret: str | bytes,
    payload: dict,
    secret_legacy: str | bytes | None = None,
) -> str:
    return _serializer(secret, secret_legacy).dumps(payload)


def verify_session(
    secret: str | bytes,
    token: str,
    max_age: int,
    secret_legacy: str | bytes | None = None,
) -> dict:
    try:
        return _serializer(secret, secret_legacy).loads(token, max_age=max_age)
    except SignatureExpired as e:
        raise ExpiredSessionError(str(e)) from e
    except BadSignature as e:
        raise InvalidSessionError(str(e)) from e


def verify_session_with_iat(
    secret: str | bytes,
    token: str,
    max_age: int,
    secret_legacy: str | bytes | None = None,
) -> tuple[dict, datetime]:
    """Same as verify_session, but also returns the signed-at timestamp."""
    try:
        payload, signed_at = _serializer(secret, secret_legacy).loads(
            token, max_age=max_age, return_timestamp=True
        )
    except SignatureExpired as e:
        raise ExpiredSessionError(str(e)) from e
    except BadSignature as e:
        raise InvalidSessionError(str(e)) from e
    return payload, signed_at
