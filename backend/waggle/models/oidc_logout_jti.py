"""OidcLogoutJti - replay-protection record for OIDC backchannel logout tokens.

Each Keycloak backchannel-logout token carries a unique `jti` claim. The
spec (OpenID Connect Back-Channel Logout 1.0 section 2.6) requires the RP
to reject duplicates. We persist the jti so the protection survives a
process restart and works across all replicas in a multi-pod deploy.

Rows are pruned by a periodic cleanup loop once they pass the retention
window (default 5 minutes); since logout tokens themselves expire after
120s, anything older than that is no longer a viable replay target.
"""

from datetime import datetime

from sqlalchemy import DateTime, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, utcnow


class OidcLogoutJti(Base):
    __tablename__ = "oidc_logout_jtis"
    __table_args__ = (Index("ix_oidc_logout_jtis_processed_at", "processed_at"),)

    jti: Mapped[str] = mapped_column(String(128), primary_key=True)
    processed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
