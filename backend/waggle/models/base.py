"""SQLAlchemy Declarative base."""

import enum
import json
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any

from sqlalchemy import DateTime, Enum, ForeignKey, LargeBinary, Uuid
from sqlalchemy.orm import DeclarativeBase, mapped_column
from sqlalchemy.types import TypeDecorator


def utcnow() -> datetime:
    return datetime.now(UTC)


def _content_fernet(domain: bytes):
    from ..config import get_settings
    from ..crypto import fernet_for_domain

    settings = get_settings()
    return fernet_for_domain(
        domain,
        settings.secret_key.get_secret_value(),
        settings.secret_key_legacy.get_secret_value() or None,
    )


class EncryptedText(TypeDecorator[str]):
    """Text encrypted at rest (Fernet under a per-column HKDF domain).

    Storage is bytea; the Python side stays str. SQL can no longer compare or
    filter on the value - every check on the contents must happen after load.
    A row that fails to decrypt raises InvalidToken on read: fail closed.
    """

    impl = LargeBinary
    cache_ok = True

    def __init__(self, domain: bytes):
        super().__init__()
        self.domain = domain

    def process_bind_param(self, value: str | None, dialect: Any) -> bytes | None:
        if value is None:
            return None
        return _content_fernet(self.domain).encrypt(value.encode("utf-8"))

    def process_result_value(self, value: Any, dialect: Any) -> str | None:
        if value is None:
            return None
        return _content_fernet(self.domain).decrypt(bytes(value)).decode("utf-8")


class EncryptedJSON(TypeDecorator[dict[str, Any]]):
    """A JSON document encrypted at rest; same contract as EncryptedText."""

    impl = LargeBinary
    cache_ok = True

    def __init__(self, domain: bytes):
        super().__init__()
        self.domain = domain

    def process_bind_param(self, value: dict[str, Any] | None, dialect: Any) -> bytes | None:
        if value is None:
            return None
        return _content_fernet(self.domain).encrypt(json.dumps(value).encode("utf-8"))

    def process_result_value(self, value: Any, dialect: Any) -> dict[str, Any] | None:
        if value is None:
            return None
        return json.loads(_content_fernet(self.domain).decrypt(bytes(value)).decode("utf-8"))


def enum_column(enum_cls: type[enum.StrEnum], *, name: str, length: int) -> Enum:
    """A varchar column constrained to an enum's values.

    `name` is the CHECK constraint name, by convention `ck_<table>_<column>`.
    Without `values_callable` SQLAlchemy persists the member NAME instead of
    its value; without `length` it derives the width from the longest value,
    shrinking the column and forcing a table rewrite.
    """
    return Enum(
        enum_cls,
        native_enum=False,
        create_constraint=True,
        values_callable=lambda e: [m.value for m in e],
        name=name,
        length=length,
    )


# The shape of an identifier column, declared once. Changing the UUID version
# or the storage type is a change here, not in six models.
UuidPk = Annotated[uuid.UUID, mapped_column(Uuid(), primary_key=True, default=uuid.uuid4)]
UserFk = Annotated[
    uuid.UUID,
    mapped_column(Uuid(), ForeignKey("users.id", ondelete="CASCADE"), index=True),
]
# Write Mapped[AccountFk | None] where the column is nullable: nullability comes
# from the annotation, not from the shared type.
AccountFk = Annotated[
    uuid.UUID,
    mapped_column(Uuid(), ForeignKey("connected_accounts.id", ondelete="CASCADE"), index=True),
]


class Base(DeclarativeBase):
    pass


__all__ = [
    "AccountFk",
    "Base",
    "DateTime",
    "EncryptedJSON",
    "EncryptedText",
    "UserFk",
    "UuidPk",
    "enum_column",
    "mapped_column",
    "utcnow",
]
