"""SQLAlchemy Declarative base."""

import enum
import uuid
from datetime import UTC, datetime
from typing import Annotated

from sqlalchemy import DateTime, Enum, ForeignKey, Uuid
from sqlalchemy.orm import DeclarativeBase, mapped_column


def utcnow() -> datetime:
    return datetime.now(UTC)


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
    "UserFk",
    "UuidPk",
    "enum_column",
    "mapped_column",
    "utcnow",
]
