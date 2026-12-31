"""Runtime configuration via pydantic-settings.

Reads env vars; missing required secrets raise on import (fail-fast).
"""

from functools import lru_cache
from typing import Literal
from urllib.parse import quote_plus

from pydantic import AliasChoices, Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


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
    # Resolution order (see _resolve_database_url validator):
    #   1. WAGGLE_DATABASE_URL (explicit override, used in dev/tests)
    #   2. ZAD's Postgres service-binding via discrete DATABASE_* env-vars
    #      (DATABASE_SERVER_HOST/PORT/USER, DATABASE_PASSWORD, DATABASE_DB,
    #      DATABASE_SCHEMA) - the validator assembles them into a
    #      `postgresql+asyncpg://` DSN.
    # Neither available is a startup error: there is no fallback database.
    database_url: str = ""
    # Discrete Postgres connection-parts injected by ZAD's service-binding
    # (no WAGGLE_ prefix). Used by _resolve_database_url to build a DSN when
    # WAGGLE_DATABASE_URL is not set. See docs/deployment.md.
    database_server_host: str = Field(
        default="", validation_alias=AliasChoices("DATABASE_SERVER_HOST")
    )
    database_server_port: str = Field(
        default="", validation_alias=AliasChoices("DATABASE_SERVER_PORT")
    )
    database_server_user: str = Field(
        default="", validation_alias=AliasChoices("DATABASE_SERVER_USER")
    )
    database_password: SecretStr = Field(
        default=SecretStr(""), validation_alias=AliasChoices("DATABASE_PASSWORD")
    )
    database_db: str = Field(default="", validation_alias=AliasChoices("DATABASE_DB"))
    # Schema -> asyncpg `search_path` via server_settings. Forwarded separately
    # from the DSN so we never need to parse query-params back out of a URL.
    database_schema: str = Field(default="", validation_alias=AliasChoices("DATABASE_SCHEMA"))
    # Populated by _resolve_database_url from database_schema. db.py forwards
    # this dict to asyncpg via
    # `create_async_engine(connect_args={"server_settings": ...})`.
    database_server_settings: dict[str, str] = Field(default_factory=dict)
    # Root directory for runtime artifacts: outgoing-files for drafts / scheduled
    # posts. Point this at the mounted volume (e.g. WAGGLE_DATA_DIR=/data) to
    # persist them. Tests may point it at a tmp dir.
    data_dir: str = "./data"
    # Per-user cap on parked (unsent) bytes; users share one volume, so the
    # disk-full guard alone would let one account starve the rest.
    max_parked_bytes_per_user: int = 1024 * 1024 * 1024
    # Operator hard clamp on any single upload. The per-file limit is normally the
    # target MM server's MaxFileSize, which a user-controlled server can inflate;
    # the dynamic value may only lower this cap, never raise it.
    absolute_max_upload_bytes: int = 200 * 1024 * 1024
    # Gotenberg converter for document previews. Empty URL turns them off.
    # Production needs both credentials.
    document_converter_url: str = ""
    document_converter_username: str = ""
    document_converter_password: SecretStr = SecretStr("")
    mattermost_base_url: str = "https://digilab.overheid.nl/chat/api/v4"
    cookie_name_base: str = "waggle_session"
    oidc_state_cookie_name_base: str = "waggle_oidc_state"
    cookie_max_age: int = 60 * 60 * 24 * 7
    cookie_renewal_threshold_seconds: int = 60 * 60 * 24
    environment: Literal["development", "production", "test"] = "development"
    # Stdlib level name (DEBUG/INFO/WARNING/...); unknown values fall back to INFO.
    log_level: str = "INFO"
    allowed_origins: str = "http://localhost:5173,http://localhost:8000"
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

    # How many proxies append to X-Forwarded-For/-Proto in front of the pod;
    # the entry this far from the right is the client. 0 ignores both headers.
    # The ZAD router is one hop; any other value there hands the caller the
    # address or loses it (see docs/security.md).
    trusted_proxy_hops: int = Field(default=0, ge=0)

    # Retention period for audit_events rows (GDPR / privacy-by-design).
    # Rows older than this many days are purged nightly by the cleanup loop.
    # Must be >= 1; 90 days is the default (3 months rolling window).
    audit_retention_days: int = Field(default=90, ge=1)

    # Retention for audit_events rows recording use of a system utility
    # (admin_key_rotation). BIO2 8.18.02 wants those kept for six months, so
    # they outlive audit_retention_days. See docs/security.md.
    audit_utility_retention_days: int = Field(default=180, ge=1)

    # Retention for sync_logs rows (sync/cleanup diagnostics; no content, but
    # an unbounded activity trail). Purged in the same nightly loop.
    sync_log_retention_days: int = Field(default=90, ge=1)

    # JTI replay-cache (#117 item 2 / NL GOV OIDC): cache size + TTL for the
    # in-memory id-token-jti tracker. Default 10000 entries with a 600s TTL
    # matches the typical id-token-lifetime. Increase if you ever serve high
    # login-throughput; lower TTL increases replay-window risk.
    oidc_jti_cache_maxsize: int = Field(default=10000, ge=1)
    oidc_jti_cache_ttl_seconds: int = Field(default=600, ge=1)

    # Keycloak sends no back-channel logout for a disabled or deleted user, so
    # the session is re-checked on the request path instead (docs/security.md).
    # 0 disables it.
    oidc_revalidate_interval_seconds: int = Field(default=300, ge=0)
    # An outage is not a refusal: the last good answer stands this long before
    # requests get a 503.
    oidc_revalidate_grace_seconds: int = Field(default=86400, ge=0)

    # Client authentication method on the Keycloak token endpoint. Only
    # client_secret is implemented; the setting exists so a later migration to
    # private_key_jwt does not need a config change on top of the code change.
    # See docs/wdr/0001-oauth-client-authentication.md for why we deviate.
    oidc_client_auth_method: str = "client_secret_basic"

    # For local dev without Keycloak: when True, require_user falls back to
    # the synthetic dev-user for legacy {"sub": "waggle-user"} cookies.
    # Defaults off in production. Integration tests opt in so the existing
    # test suite stays green during the OIDC migration.
    dev_synthetic_auth: bool = False

    # Preview-only: relax the base_url SSRF guard (allow http + loopback/
    # private hosts) so a local fake-Mattermost can be connected through the
    # normal "add server" flow. Defaults off, so the test suite and prod keep
    # the strict guard. create_app() hard-vetoes this in production.
    dev_allow_insecure_base_url: bool = False

    # Preview-only: serve a fake in-memory Mattermost (DevMockMattermostClient)
    # instead of talking to a real server, so the composer works locally without
    # one. Gated in deps.get_mm_client_for_card and scheduled_runner. Kept apart
    # from dev_synthetic_auth on purpose: that flag is forced on across the whole
    # test suite, so binding the mock to it would shadow the real client in every
    # test that resolves an MM client.
    dev_mm_mock: bool = False

    @model_validator(mode="after")
    def _derive_oidc_issuer(self) -> "Settings":
        """Build oidc_issuer from ZAD env vars when not set directly."""
        if not self.oidc_issuer and self.oidc_url and self.oidc_realm:
            self.oidc_issuer = f"{self.oidc_url.rstrip('/')}/realms/{self.oidc_realm}"
        return self

    @model_validator(mode="after")
    def _resolve_database_url(self) -> "Settings":
        """Assemble a Postgres DSN from discrete ZAD service-binding vars
        when no explicit WAGGLE_DATABASE_URL is set, and forward
        DATABASE_SCHEMA as asyncpg server_settings.search_path."""
        # Gate on the resolved field, not on os.environ: pydantic-settings loads
        # .env into the field only, so an env-file URL never reaches os.environ.
        if not self.database_url:
            if not self.database_server_host:
                raise ValueError(
                    "No database configured: set WAGGLE_DATABASE_URL, or supply the "
                    "DATABASE_SERVER_* service-binding vars."
                )
            password = quote_plus(self.database_password.get_secret_value())
            self.database_url = (
                f"postgresql+asyncpg://{self.database_server_user}:{password}"
                f"@{self.database_server_host}:{self.database_server_port}"
                f"/{self.database_db}"
            )
        # Another database would boot with foreign keys unenforced, which silently
        # disables the composite FKs that keep the tick-loop inside one tenant.
        if not self.database_url.startswith("postgresql+asyncpg://"):
            raise ValueError(
                "Waggle only supports Postgres: WAGGLE_DATABASE_URL must start with "
                "postgresql+asyncpg://"
            )
        if self.database_schema:
            self.database_server_settings = {"search_path": self.database_schema}
        return self

    @property
    def cookie_secure(self) -> bool:
        return self.environment == "production"

    def _host_prefixed(self, base: str) -> str:
        """`__Host-` in production, the bare name elsewhere.

        The prefix stops a sibling on the shared parent domain from planting a
        cookie of the same name, but it demands `Secure`, which dev over plain
        HTTP cannot give - hence the name follows the environment.
        """
        return f"__Host-{base}" if self.cookie_secure else base

    @property
    def cookie_name(self) -> str:
        return self._host_prefixed(self.cookie_name_base)

    @property
    def oidc_state_cookie_name(self) -> str:
        """The PKCE-state cookie. Planting this one is login CSRF: the victim
        finishes the callback into the attacker's account."""
        return self._host_prefixed(self.oidc_state_cookie_name_base)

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


# Mattermost's hard per-post file limit: the server rejects a post whose
# serialized FileIds exceed PostFileidsMaxRunes=300 (server/public/model/post.go),
# which is exactly 10 26-char ids. A module constant, NOT a Settings field: it is
# a protocol limit, not a deployment knob - raising it via env would only make the
# app accept files Mattermost then refuses at send time. The frontend mirrors it
# in components/attachments/attachmentLimits.ts (MAX_ATTACHMENTS); keep in sync.
MAX_FILE_REFS = 10


# The path every route of this API lives under. A deployment routes exactly
# this prefix to the backend and everything else to the frontend (WDR-0002), so
# a route mounted outside it is unreachable there while working fine on a
# laptop; tests/unit/test_api_prefix.py fails on any route that does not start
# with it. A module constant, NOT a Settings field: the ingress and the
# frontend hardcode the same path, and an env var would give three places that
# can disagree with no way to notice.
API_URL_PREFIX = "/api"


# Synthetic dev-user identifiers used while the app still runs the legacy
# password flow alongside the multi-tenant data model. Not env-overrideable:
# this is an internal placeholder, not a deployment knob. Will be removed
# once OIDC login replaces password authentication.
DEV_SYNTHETIC_OIDC_SUB = "dev-synthetic"
DEV_SYNTHETIC_EMAIL = "dev@waggle.local"

# The extra switcher personas live in `devtools.synthetic_users`, outside the
# shipped package. `create_app` hands them over here when synthetic auth is on,
# and nothing registers them otherwise: the production image does not carry that
# module at all. An empty registry means "primary user only", which is the same
# answer an unknown persona gets.
_dev_personas: list[dict[str, str]] = []


def register_dev_personas(personas: list[dict[str, str]]) -> None:
    _dev_personas[:] = personas


def synthetic_sub_for(payload: dict) -> str:
    """The synthetic oidc_sub a session payload resolves to.

    Falls back to the primary dev-user unless `dev_user` exactly matches a
    registered persona sub - so an unknown/forged value cannot impersonate
    anyone, it just lands on the default dev-user.
    """
    wanted = payload.get("dev_user")
    if any(u["oidc_sub"] == wanted for u in _dev_personas):
        return str(wanted)
    return DEV_SYNTHETIC_OIDC_SUB


def synthetic_user_by_key(key: str) -> dict[str, str] | None:
    for u in _dev_personas:
        if u["key"] == key:
            return u
    return None
