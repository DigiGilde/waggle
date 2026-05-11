"""User - multi-tenant user record."""

from datetime import datetime

from sqlalchemy import DateTime, Integer, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .base import Base, new_uuid, utcnow


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    # OIDC subject claim - immutable identifier from Keycloak.
    oidc_sub: Mapped[str] = mapped_column(String(256), nullable=False, unique=True, index=True)
    email: Mapped[str] = mapped_column(String(320), nullable=False, index=True)
    terms_accepted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    terms_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )

    # Relationships - cascade="all, delete" + passive_deletes=True lets the
    # database CASCADE handle the actual row deletion (one DELETE per child
    # table). Both SQLite (PRAGMA foreign_keys=ON in db.py) and Postgres
    # honour the FK ON DELETE CASCADE we declared on the child tables, so
    # this is portable. audit_events is intentionally excluded - those rows
    # use ON DELETE SET NULL so a system-wide audit trail survives a user's
    # deletion.
    cards = relationship("Card", cascade="all, delete", passive_deletes=True, lazy="raise")
    connected_accounts = relationship(
        "ConnectedAccount", cascade="all, delete", passive_deletes=True, lazy="raise"
    )
    settings = relationship(
        "SettingsRow", cascade="all, delete", passive_deletes=True, lazy="raise"
    )
    sync_logs = relationship("SyncLog", cascade="all, delete", passive_deletes=True, lazy="raise")
    oidc_sessions = relationship(
        "OidcSession", cascade="all, delete", passive_deletes=True, lazy="raise"
    )
    outgoing_posts = relationship(
        "OutgoingPost", cascade="all, delete", passive_deletes=True, lazy="raise"
    )
