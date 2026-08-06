"""SQLAlchemy Declarative base."""

import uuid
from datetime import UTC, datetime
from typing import Annotated

from sqlalchemy import DateTime, ForeignKey, Uuid
from sqlalchemy.orm import DeclarativeBase, mapped_column


def utcnow() -> datetime:
    return datetime.now(UTC)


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
    "mapped_column",
    "utcnow",
]
