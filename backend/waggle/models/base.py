"""SQLAlchemy Declarative base."""

import enum
import uuid
from datetime import UTC, datetime
from typing import Annotated

from sqlalchemy import DateTime, Enum, ForeignKey, String, Uuid
from sqlalchemy.orm import DeclarativeBase, mapped_column


def utcnow() -> datetime:
    return datetime.now(UTC)


def enum_column(enum_cls: type[enum.StrEnum], *, name: str, length: int) -> Enum:
    """A varchar column constrained to an enum's values.

    All four arguments matter. Without values_callable SQLAlchemy persists the
    member NAME, so the column would hold 'READING_LIST'; without length it
    derives the width from the longest value, which shrinks the column and
    forces a table rewrite.
    """
    return Enum(
        enum_cls,
        native_enum=False,
        create_constraint=True,
        values_callable=lambda e: [m.value for m in e],
        name=name,
        length=length,
    )


def unconstrained_enum_column(enum_cls: type[enum.StrEnum], *, length: int) -> String:
    """A plain varchar column, no database CHECK, no closed-set validation.

    For a column whose value set is expected to grow (a source, a provider):
    the app only ever writes today's members, but other code already guards
    against a future one it doesn't hold yet - see the `!= "mattermost"`
    checks in the mattermost-only API routes, dormant since the GitHub
    integration was removed rather than dead. A CHECK would make that guard
    code unreachable.

    This is String, not sqlalchemy.Enum(enum_cls, create_constraint=False):
    Enum rejects a value outside the Python enum on READ too, in
    _object_value_for_elem, unconditionally - independent of
    create_constraint or validate_strings. A row already holding a value the
    enum doesn't know about yet would fail to load at all, which defeats the
    point of leaving room for one. `enum_cls` is unused at runtime; it is the
    parameter Task 2/3 callers pass for symmetry with enum_column() and to
    keep one signature to import. No `name` argument either: there is no
    constraint to name.
    """
    return String(length)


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
    "unconstrained_enum_column",
    "utcnow",
]
