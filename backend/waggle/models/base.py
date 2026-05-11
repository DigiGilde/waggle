"""SQLAlchemy Declarative base."""

import uuid
from datetime import UTC, datetime

from sqlalchemy import DateTime
from sqlalchemy.orm import DeclarativeBase, mapped_column


def utcnow() -> datetime:
    return datetime.now(UTC)


def new_uuid() -> str:
    return str(uuid.uuid4())


class Base(DeclarativeBase):
    pass


# Re-exports for convenience in model definitions
__all__ = ["Base", "DateTime", "mapped_column", "new_uuid", "utcnow"]
