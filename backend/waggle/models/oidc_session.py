"""OidcSession - encrypted Keycloak refresh/access/id tokens per user."""

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, LargeBinary, String
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, new_uuid, utcnow


class OidcSession(Base):
    __tablename__ = "oidc_sessions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    user_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    # All three tokens encrypted with HKDF domain 'waggle-oidc-refresh-v1'.
    # access + id tokens stored to support revocation and id_token_hint at
    # logout. Refresh token is rotated on every successful refresh per
    # NL GOV OAuth profile (RFC 6749 §10.4).
    refresh_token_encrypted: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    access_token_encrypted: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    id_token_encrypted: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    # Keycloak session ID from the 'sid' claim in the ID token.
    # Used to match backchannel-logout tokens to the correct OidcSession row,
    # enabling immediate session invalidation when Keycloak terminates a session
    # (admin logout, password change, session timeout).
    keycloak_sid: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
