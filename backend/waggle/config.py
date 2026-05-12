"""Runtime configuration via pydantic-settings.

Reads env vars; missing required secrets raise on import (fail-fast).
"""

import os
import re
from functools import lru_cache
from typing import Literal
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# SQLAlchemy's asyncpg dialect forwards URL query-parameters as kwargs to
# asyncpg.connect(). asyncpg does not accept `options=` (a psycopg2 convention
# for passing server-side `-c key=value` flags). Some managed-Postgres providers
# (including ZAD) inject DSNs like `?options=-csearch_path%3Dwaggle`.
#
# We parse the `-c key=value` pairs out of `options=` and surface them as a
# dict that db.py passes to `create_async_engine(connect_args={"server_settings":
# {...}})`. asyncpg honours server_settings by executing `SET key=value` on each
# new connection, preserving ZAD's intent without crashing on connect.
_OPTIONS_C_PATTERN = re.compile(r"-c\s*([^=\s]+)=([^\s]+)")


def _extract_asyncpg_settings_from_url(url: str) -> tuple[str, dict[str, str]]:
    """Return (url_without_options_query, server_settings_dict).

    The URL loses the `options=` query-param; the dict holds whatever
    `-c key=value` pairs were inside it. Other query-params are preserved.
    """
    parts = urlsplit(url)
    if not parts.query:
        return url, {}
    settings: dict[str, str] = {}
    filtered: list[tuple[str, str]] = []
    for k, v in parse_qsl(parts.query):
        if k == "options":
            for match in _OPTIONS_C_PATTERN.finditer(v):
                settings[match.group(1)] = match.group(2)
        else:
            filtered.append((k, v))
    new_query = urlencode(filtered)
    cleaned_url = urlunsplit((parts.scheme, parts.netloc, parts.path, new_query, parts.fragment))
    return cleaned_url, settings


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="WAGGLE_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    secret_key: SecretStr = Field(
        description="32 bytes base64-url encoded; input for HKDF derivation"
    )
    # Legacy secret key, only set during a key-rotation window. When set,
    # decrypt-helpers will try BOTH new and legacy keys (MultiFernet pattern),
    # so existing tokens encrypted with the old key remain readable while
    # `waggle rotate-keys` re-encrypts them in batch. Remove the env-var
    # after rotation completes.
    secret_key_legacy: SecretStr = SecretStr("")
    # Two-step resolution (see _resolve_database_url validator):
    #   1. WAGGLE_DATABASE_URL (explicit override, used in dev/tests)
    #   2. DATABASE_SERVER_FULL (auto-injected by ZAD's Postgres service-binding)
    # ZAD's value is the bare `postgresql://...` form; the validator upgrades
    # it to `postgresql+asyncpg://...` so the async pool kicks in.
    database_url: str = "sqlite+aiosqlite:///./data/waggle.db"
    # Populated by _resolve_database_url from a `?options=-c key=value`-style
    # query-param on the URL (used by ZAD). db.py forwards this dict to
    # asyncpg via `create_async_engine(connect_args={"server_settings": ...})`.
    database_server_settings: dict[str, str] = Field(default_factory=dict)
    # Root directory for runtime artifacts: SQLite db (via database_url) and
    # outgoing-files for drafts / scheduled posts. Tests may point this at a
    # tmp dir; production defaults to ./data alongside the DB.
    data_dir: str = "./data"
    mattermost_base_url: str = "https://digilab.overheid.nl/chat/api/v4"
    cookie_name: str = "waggle_session"
    cookie_max_age: int = 60 * 60 * 24 * 30
    environment: Literal["development", "production", "test"] = "development"
    allowed_origins: str = "http://localhost:5173,http://localhost:8000"
    global_lockout_limit: int = 20
    global_lockout_window_seconds: int = 3600
    extension_dir: str | None = None
    # Default fail-safe: ON. Blocks every Mattermost write (scheduled posts,
    # cleanup-unsave, reactions, card-status side-effects). Production must set
    # WAGGLE_DRY_RUN=0 explicitly to enable real writes. Prevents
    # accidental writes when a preview/dev backend boots against a copy of
    # production data.
    dry_run: bool = True

    # OIDC / Keycloak configuration.
    # OIDC is disabled when oidc_client_secret is empty (the default).
    # Set either oidc_issuer directly, or oidc_url + oidc_realm (ZAD platform
    # vars) and the issuer is derived automatically via the model validator.
    oidc_issuer: str = ""
    oidc_url: str = ""  # ZAD platform var; combined with oidc_realm -> oidc_issuer
    oidc_realm: str = ""
    oidc_client_id: str = ""
    oidc_client_secret: SecretStr = SecretStr("")
    # Optional override; defaults to oidc_issuer + "/.well-known/openid-configuration"
    oidc_discovery_url: str = ""
    # Used to build redirect_uri and end-session redirect. Auto-detected from
    # the incoming request when not set.
    public_host: str = ""

    # CIDR/IP-list passed to uvicorn --forwarded-allow-ips. Required so
    # slowapi's get_remote_address() returns the real client IP via
    # X-Forwarded-For (set by the ZAD ingress controller) instead of the
    # ingress pod IP. Defaults to 127.0.0.1 (safe for local dev: only
    # loopback can spoof X-Forwarded-For). In production: set to the
    # CIDR of the ingress controller pods.
    forwarded_allow_ips: str = "127.0.0.1"

    # Retention period for audit_events rows (GDPR / privacy-by-design).
    # Rows older than this many days are purged nightly by the cleanup loop.
    # Must be >= 1; 90 days is the default (3 months rolling window).
    audit_retention_days: int = Field(default=90, ge=1)

    # Optional: required acr-claim value (eIDAS LoA). Empty = no check (default).
    # In production op ZAD: set via WAGGLE_OIDC_REQUIRED_ACR=http://eidas.europa.eu/LoA/substantial
    # of /high (te bevestigen met ZAD-team). Wanneer gezet: stuur Waggle dit
    # mee in authorization-request (acr_values=...) EN valideer in validate_id_token.
    oidc_required_acr: str = ""

    # JTI replay-cache (#117 item 2 / NL GOV OIDC): cache size + TTL for the
    # in-memory id-token-jti tracker. Default 10000 entries with a 600s TTL
    # matches the typical id-token-lifetime. Increase if you ever serve high
    # login-throughput; lower TTL increases replay-window risk.
    oidc_jti_cache_maxsize: int = Field(default=10000, ge=1)
    oidc_jti_cache_ttl_seconds: int = Field(default=600, ge=1)

    # Client-authentication-method op het Keycloak token-endpoint.
    # NL GOV OAuth profile schrijft `private_key_jwt` (of mTLS) verplicht voor;
    # ZAD-Keycloak-realm gebruikt nu `client_secret`. Setting toegevoegd voor
    # toekomstige migratie zonder code-wijziging. Default blijft client_secret.
    # Zie docs/deployment.md "Formele afwijking van NL GOV OAuth-standaard".
    oidc_client_auth_method: str = "client_secret_basic"

    # For local dev without Keycloak: when True, require_user falls back to
    # the synthetic dev-user for legacy {"sub": "waggle-user"} cookies.
    # Defaults off in production. Integration tests opt in so the existing
    # test suite stays green during the OIDC migration.
    dev_synthetic_auth: bool = False

    @model_validator(mode="after")
    def _derive_oidc_issuer(self) -> "Settings":
        """Build oidc_issuer from ZAD env vars when not set directly."""
        if not self.oidc_issuer and self.oidc_url and self.oidc_realm:
            self.oidc_issuer = f"{self.oidc_url.rstrip('/')}/realms/{self.oidc_realm}"
        return self

    @model_validator(mode="after")
    def _resolve_database_url(self) -> "Settings":
        """Pick up DATABASE_SERVER_FULL (ZAD service-binding) when no override is set,
        upgrade bare postgresql:// URLs to use the asyncpg driver, and translate
        psycopg2-style `?options=-c key=value` query-params into asyncpg-compatible
        server_settings."""
        if "WAGGLE_DATABASE_URL" not in os.environ and os.environ.get("DATABASE_SERVER_FULL"):
            self.database_url = os.environ["DATABASE_SERVER_FULL"]
        if self.database_url.startswith("postgresql://"):
            self.database_url = "postgresql+asyncpg://" + self.database_url.removeprefix(
                "postgresql://"
            )
        if self.database_url.startswith("postgresql+asyncpg://"):
            self.database_url, self.database_server_settings = _extract_asyncpg_settings_from_url(
                self.database_url
            )
        return self

    @property
    def cookie_secure(self) -> bool:
        return self.environment == "production"

    @property
    def allowed_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.allowed_origins.split(",") if origin.strip()]


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    # model_validate({}) is the typed entry-point: BaseSettings still reads
    # env / .env for required fields, but the call site is checker-friendly
    # (model_validate's signature accepts a dict, not the synthesised __init__
    # that pydantic generates from the model's required fields).
    return Settings.model_validate({})


# Synthetic dev-user identifiers used while the app still runs the legacy
# password flow alongside the multi-tenant data model. Not env-overrideable:
# this is an internal placeholder, not a deployment knob. Will be removed
# once OIDC login replaces password authentication.
DEV_SYNTHETIC_OIDC_SUB = "dev-synthetic"
DEV_SYNTHETIC_EMAIL = "dev@waggle.local"
