"""TriageRule - the user's own placement of a channel in the Postvak.

A row exists only where the user overrode the Mattermost sidebar seed, so the
absence of a row is meaningful: it is what lets a reorganised sidebar move an
untouched channel while an overridden one stays where the user put it.
"""

from datetime import datetime
from enum import StrEnum

from sqlalchemy import DateTime, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .base import AccountFk, Base, UserFk, UuidPk, enum_column, utcnow


class TriageScope(StrEnum):
    TEAM = "team"
    CHANNEL = "channel"


class TriagePriority(StrEnum):
    TOP = "top"
    FEED = "feed"
    HIDDEN = "hidden"


class TriageRule(Base):
    __tablename__ = "triage_rules"
    __table_args__ = (
        UniqueConstraint("account_id", "scope", "scope_id", name="ux_triage_rules_scope"),
    )

    id: Mapped[UuidPk]
    user_id: Mapped[UserFk]
    account_id: Mapped[AccountFk]
    scope: Mapped[TriageScope] = mapped_column(
        enum_column(TriageScope, name="ck_triage_rules_scope", length=16), nullable=False
    )
    # A Mattermost id, so no foreign key: Waggle keeps no channels or teams of
    # its own. 26 characters is the shape MM uses.
    scope_id: Mapped[str] = mapped_column(String(26), nullable=False)
    priority: Mapped[TriagePriority] = mapped_column(
        enum_column(TriagePriority, name="ck_triage_rules_priority", length=16), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )
