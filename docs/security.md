# Security architecture

An overview of the security primitives and design choices in Waggle. Intended
for reviewers (internal audit, NCSC, external consultancy) and for developers
adding new security-relevant code. For production deploy steps and environment
variables, see [`deployment.md`](deployment.md); for what is stored about whom
and for how long, [`privacy.md`](privacy.md).

## Threat model

Multiple users, one process, one pod, one shared volume. Hosted on the Dutch
government cloud (ZAD / `rijksapp.nl`). The primary assets to protect:

- Mattermost tokens for the user's personal account
- OIDC refresh tokens for the Keycloak session
- Cookies + session data during the login flow
- The content of saved Mattermost messages (privacy)

The primary attack vectors:

- Token exfiltration through SQL injection or file read
- XSS / CSRF against the SPA
- Replay attacks on login tokens
- **Cross-tenant leaks**: one user's data, tokens or outgoing messages
  reachable through another user's session
- Man in the middle on the transport layer (the ZAD ingress handles TLS)
- Compromise of the ZAD Keycloak realm (out of scope; the assumption is that
  the ZAD platform is more secure than our app)

### Cross-tenant isolation is a primary requirement

Since OIDC login was introduced, multiple users run in the same process.
Isolation is therefore not an out-of-scope item but a core requirement, and it
rests on two layers:

- **On the request path**: every tenant table has a `user_id` FK and every query
  goes through `Depends(require_user)`.
- **Off the request path**: the outgoing queue (`scheduled_runner`) runs without
  a user and does not have that guard rail. There, isolation is a *database
  guarantee*. `outgoing_posts` has composite foreign keys to `cards(id,
  user_id)` and `connected_accounts(id, user_id)`: a row cannot hang off someone
  else's card, and the account whose token sends the row is, by constraint, an
  account belonging to the owner of that row. The runner reads its sender from
  the row, never from the card.

What falls **outside** the scope: advanced DoS protection (the ZAD ingress
handles rate limiting at the network level) and targeted attacks on ZAD
infrastructure.

## Crypto primitives

### HKDF domain separation

The raw `WAGGLE_SECRET_KEY` is **never** used directly. Every crypto context
derives its own key through HKDF-SHA256 with a unique domain string. Nine
domains:

| Domain | Use |
|---|---|
| `waggle-fernet-v1` | Fernet key for Mattermost token encryption at rest |
| `waggle-cookie-v1` | itsdangerous `TimedSerializer` key for the session cookie |
| `waggle-oidc-refresh-v1` | Fernet key for OIDC refresh/access/id tokens at rest |
| `waggle-oidc-state-v1` | Starlette `SessionMiddleware` key for the PKCE state cookie |
| `waggle-parkedfile-v1` | Fernet key for parked outgoing attachments at rest |
| `waggle-cardcontent-v1` | Fernet key for `cards.source_data` + `cards.notes` at rest |
| `waggle-outgoing-v1` | Fernet key for `outgoing_posts.content` at rest |
| `waggle-iphash-v1` | HMAC key for the pseudonymous origin marker in `audit_events.ip_hash` and log lines |
| `waggle-cachekey-v1` | HMAC key for the per-account channel-label cache scope |

Source: `backend/waggle/crypto.py` - its module docstring carries the same list,
and that is the one to keep in sync when a domain is added.

**Why**: compromising one domain key does not imply access to the others. When
adding a new crypto domain, always use a **new versioned string**
(`waggle-<name>-v1`), never reuse an existing one.

### HKDF non-zero salt

`_derive_key` uses `salt=b"waggle-2026"` (fixed at application level, not
rotation-proof). It avoids the zero-salt fallback from RFC 5869. Functionally it
would also work with `salt=None` provided `WAGGLE_SECRET_KEY` has enough
entropy, but a non-zero salt is best practice.

Source: `backend/waggle/crypto.py:HKDF_SALT`.

### MultiFernet rotation

`fernet_for_tokens()` and `_fernet_for_oidc()` optionally return a
`MultiFernet([new, legacy])` when `secret_legacy` is supplied. The encrypt path
always uses the first key (the new one); the decrypt path tries both in order.
During a key rotation this keeps every existing ciphertext readable while all
new writes encrypt with the new key.

Operationally: `WAGGLE_SECRET_KEY_LEGACY` is set **only** during the rotation
window (~24h). The `waggle rotate-keys` CLI re-encrypts every token row and
every encrypted content cell; after that `WAGGLE_SECRET_KEY_LEGACY` can go.

Source: `backend/waggle/crypto.py:fernet_for_tokens` +
`backend/waggle/admin_cli.py:rotate_keys`.

Cookie signing follows the same pattern through itsdangerous's list-of-keys API
in `backend/waggle/auth.py:_serializer`.

### Fernet TTL on OIDC refresh tokens

`decrypt_oidc_token` accepts a `ttl_seconds` parameter. Refresh tokens only
decrypt if the Fernet timestamp falls within `oidc_session.expires_at + 7 days`.
This limits the window for stolen-token replay if a backup or DB dump from a
distant date turns up.

Source: `backend/waggle/services/auth_service.py:_refresh_token_ttl`.

## OIDC validation (NL GOV profile)

`backend/waggle/integrations/oidc.py:validate_id_token` runs the following
checks per id token:

1. **Signature**: against Keycloak's JWKS (60-min cache, stale fallback on a
   network error during the JWKS fetch).
2. **`iss`**: exact match with `WAGGLE_OIDC_ISSUER`.
3. **`aud` / `azp`**: the client id must be in the `aud` list or appear as
   `azp`.
4. **`exp`**: authlib built-in (claim.validate()).
5. **`iat`**: at most 5 min in the future (clock-skew tolerance).
6. **`jti` replay**: an in-memory `TTLCache` (default 10000 entries / 600s)
   tracks previously seen `jti` values. Reuse means reject. Configurable through
   `WAGGLE_OIDC_JTI_CACHE_MAXSIZE` + `_TTL_SECONDS`.
7. **`acr`** (optional): when `WAGGLE_OIDC_REQUIRED_ACR` is set,
   `claims["acr"]` must match exactly. The level is requested in the
   authorization request at the same time (`acr_values=`).
8. **`nonce`** (optional): when the caller supplies an `expected_nonce`,
   `claims["nonce"]` must match. For the refresh flow, where there is no nonce,
   this check is skipped.

Login init generates a fresh nonce per request through
`secrets.token_urlsafe(32)`, stores it in the PKCE state cookie and sends it
along in `authorize_redirect()`. On callback the stored nonce is compared with
the `nonce` claim in the id token.

Source: `backend/waggle/api/auth.py:login` + `callback`.

## Transport + middleware

### Origin validation (CSRF)

All mutating verbs (POST/PUT/PATCH/DELETE) check `Origin` against
`WAGGLE_ALLOWED_ORIGINS`. A mismatched origin means 403. Service paths
(backchannel logout, and so on) are excluded through `CSRF_EXEMPT_PATHS`.

Source: `backend/waggle/api/middleware.py:make_origin_middleware`.

### Sec-Fetch-Site (CSRF defence in depth)

For modern browsers the `Sec-Fetch-Site` request header is checked:
`cross-site` on a mutating verb means 403. It cannot be spoofed from
JavaScript, so it is more reliable than Origin alone. A missing header (older
clients) falls through to the Origin check.

Source: `backend/waggle/api/middleware.py` (same middleware function).

### Rate limiting (per user, IP as fallback)

`slowapi` with a custom `key_func`: with a valid session cookie (an HMAC check
only, no database hit) the bucket is the logged-in user; without a valid cookie
it falls back to the client IP. This is fairer in a multi-tenant setup - one
user behind a shared NAT does not fill everyone's bucket - and it stays a bucket
per user, never one global key. Endpoints without a cookie
(`/api/auth/login`, backchannel logout) remain per IP.

- `/api/auth/login`: 20/hour (per IP, no cookie)
- `/api/me` DELETE: 3/hour
- Export: 5/hour
- Import: 10/hour
- Scheduling a new message (`POST /api/scheduled-posts`): 30/hour
- Sending directly (`POST /api/messages`): 30/minute
- Channel/people picker (`GET /api/mm/targets` / `POST /api/mm/people`): 60
  and 20/minute respectively

The IP fallback needs the client address the ZAD router appends to
`X-Forwarded-For`. `WAGGLE_TRUSTED_PROXY_HOPS` (image default `1`) makes the app
take that entry, the rightmost one; see "The client address".
With `0` every IP-keyed request would see the router pod's address and those
clients would share a single rate-limit bucket.

### PII redaction in logging

All logging runs through one pipeline: structlog renders through a
`ProcessorFormatter` on the root handler, and that same chain also processes
stdlib `logging` records and the uvicorn loggers (which propagate explicitly to
root instead of using their own handlers). Redaction runs at exactly one point
in that chain and scrubs known secret shapes, including in quoted/JSON form, in
nested field values and in traceback text:

- `Authorization: Bearer <x>` and `"Authorization": "Bearer <x>"`
- `Cookie:`/`Set-Cookie:` values (all pairs, not just the first)
- `token=x`, `"token": "x"`, `access_token`, `MMAUTHTOKEN`, ...
- OAuth query parameters (`?code=`, `&state=`) in URLs and access log lines
- event fields with a secret-sounding name (`token`, `password`,
  `authorization`) are replaced wholesale with `REDACTED`

Redaction is a best-effort safety net over known patterns. The primary defence
remains source-side sanitization: log `str(exc)` or an allowlist summary
(`_sanitize_error`), never raw payloads or headers.

Three adjacent surfaces are closed at the source rather than in the pipeline:
SQLAlchemy errors stringify without bind parameters (`hide_parameters=True` on
the engine, so a failed card insert cannot put message text in a traceback),
422 responses carry `type`/`loc`/`msg` but never the submitted `input`, and
the rate limiter's refusal log carries a hashed bucket key instead of a raw
client IP.

Outbound URLs are kept out of the log on both paths, because they carry
Mattermost channel, post and user ids - the identifiers the request log above
deliberately excludes by dropping the query string (AVG art. 5(1)(c)).

- **The happy path**: `httpx` and `httpcore` are pinned to `WARNING`. httpx
  logs `HTTP Request: GET <full url>` at `INFO`, so every successful call
  would otherwise be one log line with the ids in it. Warnings and errors from
  those libraries still come through.
- **The error path**: `raise_for_status()` produces
  `Client error '403 Forbidden' for url '<full url>'`, and the last-resort
  handlers in `sync_runner`, `scheduled_runner` and `cleanup_runner` log the
  exception. Two independent guards: those handlers pass the exception through
  `sync_service._sanitize_error` first, so the `error=` field is only
  `<ClassName>: HTTP <status>`; and `_REDACT_PATTERNS` rewrites `for url '...'`
  to `REDACTED`, which is what reaches the rendered traceback (the traceback
  is a string in the event dict by the time the redactor runs). The tracebacks
  are kept - they are why those handlers exist.

The log level is configurable through `WAGGLE_LOG_LEVEL` (default `INFO`). Every
request gets a `request_id` through middleware that travels with all log lines
for that request.

Source: `backend/waggle/logging_config.py`.

## Session cookies

`SessionMiddleware` (Starlette) for the PKCE state during the OIDC redirect
(`__Host-waggle_oidc_state` in production, `waggle_oidc_state` in development):

- 10 minute TTL
- `HttpOnly`, `SameSite=Lax`
- `Secure` flag set automatically in production
  (`WAGGLE_ENVIRONMENT=production`)
- Signed with `oidc_state_signing_key(secret)` - its own HKDF domain

Post-auth session (`__Host-waggle_session` in production, `waggle_session` in
development, where the prefix's `Secure` requirement cannot be met):

- 7 day sliding TTL (configurable through `WAGGLE_COOKIE_MAX_AGE`), re-signed
  once the cookie is older than a day
- `HttpOnly`, `SameSite=Lax`, `Secure` in prod
- itsdangerous `TimedSerializer` with `cookie_signing_key(secret)`
- `__Host-` in production because Waggle shares `rijksapp.nl` with sibling
  applications: without it any of them can set a cookie of the same name for
  the parent domain, and the browser sends both (cookie tossing / forced
  login). The prefix makes the browser refuse a cookie of that name unless it
  is `Secure`, `Path=/` and has no `Domain` - all three of which Waggle
  already satisfied. `WAGGLE_COOKIE_NAME_BASE` names the unprefixed part.
  The PKCE-state cookie above carries it for the same reason and needs it
  more: a sibling that plants its own state and verifier there walks the
  victim through the callback into the attacker's account (login CSRF), so
  any Mattermost token linked afterwards is stored under the attacker's
  identity. `SessionMiddleware` already met the other two preconditions
  (`Path=/` by default, `Domain` never set).

### What bounds a live session

Three things, in order of how fast they bite:

1. **Revalidation against Keycloak** - every `WAGGLE_OIDC_REVALIDATE_INTERVAL_SECONDS`
   (default 300) the request path presents the stored refresh token to the token
   endpoint once per session. Keycloak checks there what no cookie can: that the
   user still exists, is still enabled, and that the session was not revoked.
   `invalid_grant` deletes the `oidc_sessions` row and refuses the request, so the
   browser lands on the login page.
2. **The 7-day sliding cookie window** above, plus the idle-session sweep below.
3. **Back-channel logout**, immediate but only on an explicit sign-out.

The pull path exists because the push path does not cover everything: Keycloak
sends a back-channel logout when a session ends, and stays silent when an admin
disables or deletes a user. Without revalidation such an account keeps working
until its cookie goes idle.

Login asks for `offline_access` alongside `openid email profile`, so the stored
refresh token is an offline token: not subject to SSO Session Max (10 hours), with
a 30-day idle window. Consent is off on the Waggle client, so this adds no consent
screen - there is no step to look for. It is an optional client scope: a provider
that does not grant it returns an ordinary token, and the session then degrades to
cookie-only, which is what every session was before this existed.

**Cutting a user off, from Keycloak.** Verified against Keycloak 26 docs and
source on 2026-09-20, because the obvious button is not the one that works:

| Action | Effect on a Waggle session |
|---|---|
| Users -> Enabled off | Next revalidation gets `invalid_grant` ("User disabled"), so gone within the interval. The broadest and simplest |
| User -> Consents -> Revoke | Revokes the offline token for this client only (`revokeOfflineToken`), so revalidation trips on the same call |
| Realm settings -> Sessions -> Revocation, push | Invalidates every token issued before that moment, offline ones included. For a wider incident |
| User -> Sessions -> Sign out | Ends the Waggle session through back-channel logout, but leaves the offline token valid at Keycloak: `UserResource.logout()` walks only online sessions |
| Waiting for the SSO session to expire | Nothing. An offline session has its own idle window and outlives SSO Session Idle and Max |

All of these are actions in the ZAD realm. A disable at SSO-Rijk itself does not
reach us: the realm brokers SSO-Rijk over SAML and imports the user locally, and
the refresh grant reads that local `enabled` flag without ever asking upstream
(`TokenManager.validateToken`). `syncMode: FORCE` only re-applies mapped
attributes during an interactive login, and account status is not one of them.
Someone whose central account is closed can no longer log in, but an existing
session keeps working until its cookie goes idle. Raised with the platform team.

"Keycloak says no" and "Keycloak cannot be reached" are deliberately not the same
answer. A network error, a timeout or a 5xx is tolerated for
`WAGGLE_OIDC_REVALIDATE_GRACE_SECONDS` (default 24 hours) from the first failure,
logged as a security event, and only then refused with a 503 - the session row is
never deleted on an outage. A day rather than minutes because the alternative is
worse on both counts: before this check existed a session outlived a closed account
by the cookie's seven days, and a short window would take Waggle down with the
identity provider. The cost is that someone who can cut the pod off from Keycloak
can stretch a revoked session by that long. While Keycloak is failing, an attempt runs at most every 15
seconds, so an outage does not cost every request its 5-second timeout.

A successful revalidation writes nothing. This realm has Revoke Refresh Token off,
so the stored token stays the valid one, and the fresh access token would only ever
serve a revocation at logout, where revoking the refresh token ends the session
anyway. The last-validated timestamp is per process, like the jti cache: a second
replica asks on its own schedule, one call per interval per replica.

The synthetic dev-user (`WAGGLE_DEV_SYNTHETIC_AUTH=1`) has no `oidc_sessions` row
and never reaches this path.

Source: `backend/waggle/services/oidc_revalidation.py`, hooked in at
`api/deps.py:require_user` and `api/auth.py:me`.

### Idle-session sweep

An hourly `session_purge` loop deletes `oidc_sessions` rows that have been idle
longer than `WAGGLE_COOKIE_MAX_AGE`, the window the session cookie itself
lives in: past it no cookie can reach the row any more. Liveness comes from
`last_seen_at`, stamped by the request middleware at most once a minute, and
falls back to `created_at` for a login that was never used again.

The rows carry Fernet-encrypted Keycloak refresh, access and id tokens, so this
is storage limitation (AVG art. 5(1)(e)) as much as session hygiene: without it
every user who closes the tab instead of logging out leaves those tokens at rest
forever. The loop runs even under `WAGGLE_DRY_RUN`, like `audit_purge`, and
appears as `session_purge` in `/api/health`.

Source: `backend/waggle/services/auth_service.py:purge_idle_oidc_sessions`.

## Frontend-side CSP

Nginx serves the SPA with a strict CSP (no `'unsafe-inline'`):

```
default-src 'self';
script-src 'self';
style-src 'self';
img-src 'self' data:;
font-src 'self' data:;
connect-src 'self';
frame-ancestors 'none';
frame-src 'self' blob:;
object-src 'none';
media-src 'self';
worker-src 'self';
base-uri 'self';
form-action 'self';
upgrade-insecure-requests
```

`connect-src` and `form-action` are `'self'` only: the SPA talks exclusively to
its own same-origin backend. The redirect to Keycloak is a top-level navigation
(covered by neither directive), so the Keycloak origin does not need to be
allowlisted here. The config is static (no more `${OIDC_ISSUER}`
substitution).

`media-src 'self'` permits the video lightbox: a clip plays from
`/api/mm/file/<id>`, the same byte proxy every other attachment comes from, so
no third-party origin is involved.

`frame-src 'self'` permits the HTML attachment preview: it loads the
same-origin endpoint `/api/mm/file/...?preview=html` in a sandboxed iframe. That
response is locked down in its own right (backend CSP `sandbox allow-scripts`,
opaque origin, no network), so allowing same-origin frames stays safe while
`frame-ancestors 'none'` still forbids anyone from embedding the SPA itself.

`blob:` in `frame-src` permits the office-document preview: the page fetches
the converted PDF itself and frames it as a blob URL, so a failed or slow
conversion ends in a message instead of an error body inside the frame. A blob
URL can only be made by the page's own script, and it inherits the page's
policy (`object-src 'none'` included, and Chromium's PDF viewer still renders it,
verified on Chrome for Testing 153).

Plus seven other security headers: HSTS with the preload token, X-Frame,
X-Content-Type, Referrer-Policy, Permissions-Policy, COOP, CORP. See
`containers/frontend/default.conf`.

## Key rotation

Step-by-step procedure: see the "Key rotation" section in
`docs/deployment.md`.

## Coordinated Vulnerability Disclosure

`/.well-known/security.txt` redirects to
`https://www.ncsc.nl/.well-known/security.txt` (the NCSC runs the CVD process
for the Dutch central government). Configuration in
`containers/frontend/default.conf` (nginx) + `backend/waggle/main.py` (FastAPI
route, fallback for local dev). See `SECURITY.md` for the disclosure policy.

## Security scanning in CI

`.github/workflows/security-scan.yaml` runs on push to `beta`, on PRs to
`beta`, nightly at 04:00 UTC and on manual dispatch:

- `pip-audit`: Python SCA through OSV
- `bandit`: Python SAST
- `npm audit`: JS SCA of the production dependencies, fails on high or critical
- `trivy fs`: filesystem scan for vulnerabilities, secrets and misconfigurations
- `trivy`: SBOM generation (SPDX + CycloneDX as an artifact)
- `report`: on a failed nightly run, opens the issue "Nightly security scan is
  failing", or comments on it if one is open (a cron run posts no commit status)

Plus `trivy image` against the built images before the push to the registry, in
the `_container-build` workflow and, for the converter, in `converter.yaml`, and
`gitleaks` over the full history of HEAD in the `pre-commit` job of `ci.yml`.

`trivy fs` and `trivy image` fail on a HIGH or CRITICAL finding that has a fix
(`--ignore-unfixed`), except the converter's gate in `converter.yaml`, which
fails on CRITICAL only. The backend and frontend images are scanned when they
are built (PRs, pushes to `beta`, tags), and the nightly and manual runs scan
the newest release's images again (`image-scan`, pulled from `ghcr.io`), so an
advisory published after a release turns the scan red. A new release clears it.
The converter's image is scanned when `converter.yaml` builds it (PRs and pushes
to `beta` that change it, and its manual runs), on CRITICAL only, and the same
nightly and manual runs scan `waggle-converter:production` (`converter-image`)
on HIGH and CRITICAL. That tag is what the last manual `converter` run
deployed, so a fix that is merged but not deployed keeps the scan red. Until
the first rollout the scan reads `:latest` and says so. No release rebuilds
the converter: a finding clears when the Gotenberg update that fixes it is
merged and deployed with a run of the `converter` workflow.

Tool versions are pinned: `trivy` by image digest in
`.github/images/Containerfile`, `uv` in `containers/backend/Containerfile`,
and `bandit` and `pre-commit` through the `ci` group in `uv.lock`. Dependabot
(`.github/dependabot.yml`) raises weekly PRs for version bumps and daily ones
for container images. It holds a new release back for three days, except for a
security fix and for the document converter. Transitive Python dependencies move along with them. Transitive
npm dependencies move for a security fix only.

## Parked attachments

Attachments belonging to drafts, scheduled messages and replies sit on disk
under `<data_dir>/outgoing-files/` until the moment of sending; Waggle only
uploads them at send time. The content is encrypted at rest with Fernet under
its own HKDF domain (`waggle-parkedfile-v1`), so a volume snapshot or backup
does not give the content away. There is a per-user ceiling
(`WAGGLE_MAX_PARKED_BYTES_PER_USER`, default 1 GB).

Source: `backend/waggle/services/outgoing_files.py`.

### Orphan sweep (7 days)

An attachment that gets detached in the composer (chip removed, tab closed
before the draft was saved) no longer hangs off any row. A daily loop deletes
such loose directories once they are older than 7 days. Anything still
referenced by a draft, scheduled message or sent message stays - the references
are collected across all users.

Source: `backend/waggle/services/cleanup_runner.py:run_orphan_file_sweep_once`.

## Content at rest

Message content does not rest in Waggle at all: a card stores references
only (post id, channel, permalink), and the message, author and attachments
are fetched from Mattermost per request through `POST /api/mm/cards/content`
- the same pass-through stance as the thread and channel panels, `no-store`
included. What the database still holds - the reference blob in
`cards.source_data`, `cards.notes` and `outgoing_posts.content` - is
Fernet-encrypted application-side under its own HKDF domain
(`waggle-cardcontent-v1`, `waggle-outgoing-v1`), stored as bytea. A database
dump, backup or SQL-injection read therefore yields no message text, no
notes and no unsent drafts. The trade: SQL cannot filter on these columns,
so the note filter and the retention sweep's note check run in Python after
load - which they already did.

Every draft and scheduled message is such an `outgoing_posts` row, a reply
typed in the Postvak included: it is saved as you type and survives logout on
purpose, so an unsent reply can be picked up again from "Concepten". It goes
when it is sent or discarded, or with its card, Mattermost account or user
(cascade);
retention never removes a draft by age. Only the text is encrypted: where it
goes stays readable in SQL, namely the channel, team and DM display names and
the Mattermost ids (`channel_id`, `root_id`, `dm_user_id`).

Source: `backend/waggle/models/base.py` (`EncryptedJSON`/`EncryptedText`) +
the model columns in `models/card.py` and `models/outgoing_post.py`.

## Mattermost data that passes through the backend

Waggle only stores what you save yourself. Two panels additionally fetch messages
that never reach the database, both available on any Mattermost card:

- The thread panel fetches the whole thread around a saved message.
- The channel panel fetches a window of roughly five messages before and after a
  saved message, and about five more per click in either direction. The card's
  own thread is folded inside that window and unfolds on request.

Both are pass-through: fetched on request, rendered, not stored. The channel
window only leaves on a button press. The thread is fetched for every card you
open, because the saved message shows its reactions before either panel is.

The channel endpoint is the only Mattermost read endpoint carrying a rate limit,
at 60 per minute per user. Its siblings do not, because they make one request per
card you open, where this one paginates on click and has no ceiling of its own. A
window request fans out to five Mattermost calls, so the limit is a brake on a
runaway loop rather than a quota: it sits far enough above deliberate clicking
that paging back through a channel cannot reach it.

Placing a reaction is allowed on any message in the card's channel, not only
within its thread, because a context message has to be reactable too. That takes
the reach from "messages in threads of your cards" to "messages in channels where
you have a card". Your own token can already reach those messages through
Mattermost itself; the difference only counts for a hijacked session, which the
session cookie, the Origin check and the same rate limit stand against.

Attachments are not scanned for malware. Waggle passes on the bytes Mattermost
serves, which Mattermost serves to its own clients too, so scanning belongs at
upload, on the Mattermost server (for example the community-supported Antivirus
plugin, which hands each upload to ClamAV).

Source: `backend/waggle/api/mm_context.py`, `backend/waggle/api/mm_thread.py` and
`_assert_post_in_card_channel` in `backend/waggle/api/reactions.py`.

## Office-document previews

Word, ODF text and RTF documents and PowerPoint/ODF presentations (`.docx .odt
.doc .rtf .pptx .odp .ppt`) can be previewed as PDF. Spreadsheets (`.xlsx .xls
.ods`) are not: their cards download, and the content gate refuses a
spreadsheet as the main document. Calc is still reachable: a text document or
presentation may embed a spreadsheet object, which LibreOffice can load with
Calc's import code. The backend fetches the attachment through the same
token-scoped proxy as every other file, checks what the bytes are, sends them
to a Gotenberg converter, and returns the PDF inline and `no-store`. Nothing is
cached server-side. The browser's built-in PDF viewer renders the result, as it
does for PDF attachments. On a device that cannot show a PDF in a frame (phones
and tablets), the card opens the conversion endpoint in a new tab directly. A
file over 20 MiB downloads instead. The decision is
[WDR-0018](wdr/0018-office-previews-through-a-converter-component.md).

LibreOffice parses untrusted files, so the design assumes a malicious document
can take over the converter, and makes sure that gains nothing:

- **A component of its own.** No Mattermost token, no database credentials,
  no volume. It receives the bytes of one file under the name
  `document.<ext>`, where `<ext>` is what the content gate detected, plus
  `nativeTaggedPdf=true`, no filename, title or other metadata. Gotenberg
  writes the upload to its own temporary directory inside the container (no
  volume), for the length of the request.
- **A content gate before it** (`office_sniff.py`, standard library only).
  LibreOffice picks its import filter by content, not by name, so a workbook
  named `.docx` would open in Calc and HTML or random bytes would convert. The
  gate classifies the bytes (OOXML and ODF by their zip structure, `.doc` and
  `.ppt` by their OLE2 streams, RTF by its header) and refuses with
  `not-a-document` anything that is not a Word or presentation family matching
  the extension. Encrypted files get `password-protected`. A malformed file
  classifies as unknown instead of raising. What bounds it:
  - **Exact, as LibreOffice reads it.** Where the gate normalised (letter case,
    `%` escapes and `..` in a relationship target, a content type matched as a
    substring), a package could pass as Word while LibreOffice's own detector
    found no Writer filter and fell back to trying every import filter. The gate
    now matches the way `oox/source/core/filterdetect.cxx` does: exact member
    names (`[Content_Types].xml`, `_rels/.rels`, the main part), a relationship
    target of plain path segments only, Override and Default matched
    case-sensitively, and only the exact content types LibreOffice maps to a
    Writer or Impress filter. Macro-enabled OOXML and ODF master documents
    (`text-master`, which pull in other files) are refused.
  - **Zip structure, before anything is unpacked**: entry count, declared total
    uncompressed size (200 MiB), zip-level encryption, duplicate names (also
    case-insensitively), overlapping members or a local name that differs from
    the central directory, a compressed size no deflate stream could have, and
    any compression method but stored or deflate (bzip2, lzma and the rest
    decompress without an output bound).
  - **Bounded reads**: every member the gate reads whole gets a sized read of
    cap + 1 bytes and is refused when more comes back, whatever size it declares,
    and refused above a 100:1 compression ratio from 1 MiB up. The caps are
    1 MiB for `[Content_Types].xml` (a deck of a thousand slides lists every
    part), 64 KiB per relationship part, 256 KiB for the ODF manifest and 128 B
    for `mimetype`. The main part's root is read from a 64 KiB prefix. The scans
    below stream a member under limits of their own, and only the SVG scan also
    checks the ratio. Members the gate never reads (pictures, media) fall under
    the 200 MiB total only. Any decompression or CRC error is the gate's own
    refusal.
  - **OOXML main part**: the content-type table must give it one reading. More
    than one Override for its name, more than one Default for its extension, an
    Override and a Default naming different office families, more than one
    `officeDocument` relationship, or a relationship whose `TargetMode` is
    anything but `Internal` is refused, because LibreOffice and the gate could
    otherwise read different entries. A second, independent check parses the
    part's first 64 KiB with expat, namespaces resolved, and stops at the root
    start tag: the root must be WordprocessingML `document` (Word) or
    PresentationML `presentation` (presentations), in the transitional or the
    strict namespace. A DOCTYPE, a non-UTF-8 encoding, a NUL byte or a prefix
    that ends before the root tag is complete is refused. A workbook never passes
    as Word or PowerPoint, whatever its content types say.
  - **No imported HTML and no external SVG references.** Both are import routes
    that reach outside the document (see "Residual risk" below). In a Word
    package the gate refuses any `altChunk` element in any member LibreOffice's
    parser could read as XML, a member that expat cannot read the same way (not
    UTF-8 or UTF-16 behind a BOM, not well-formed, a DOCTYPE with declarations
    of its own) and any `aFChunk` relationship. It also refuses any SVG member,
    found by name, by declared type or by LibreOffice's own content sniff, that
    references anything but a `#` fragment or a raster `data:` image. Both scans
    stream through expat, so entities, character references and CDATA read as
    LibreOffice reads them, within 64 MiB of XML each, 8 MiB for one token and 1
    MiB for one `<style>`. The parser's own state is bounded as well, because a
    few kilobytes of zip can unpack into XML that makes it hold gigabytes: 256
    levels of nesting, 10,000 distinct names, 10,000 attributes on one long tag,
    and every element and attribute counts as 32 bytes of the 64 MiB. The
    slowest file we could build that still passes takes the backend about a
    second. One over a limit is refused within half a second, without the memory
    growing. A member that is itself a zip package gets the `altChunk` element
    check and the SVG check too, in OOXML and ODF alike, because LibreOffice
    imports it as an embedded document: three levels deep, within 32 MiB of
    embedded data and the entry and XML limits of the document around it. A
    deeper or unreadable embedded package is refused. An OLE object is not
    scanned, whether it is a compound file inside a docx or pptx or an object in
    a `.doc`, `.ppt` or `.rtf`: LibreOffice keeps it as it is and draws its
    stored preview. The contract test checks that for a docx and an rtf, so a
    converter that starts converting such objects fails its build. The exception
    is an OOXML file encrypted with Office's default password: LibreOffice opens
    and imports it, and the gate cannot read into it. On the pinned image it
    reaches nothing, because what the gate refuses
    loads nothing there by itself.
  - **OLE2**: `.doc` needs the Word 97 or Word 6/95 identifier at the start of
    its `WordDocument` stream, and a root that also holds streams another
    importer keys on (Visio, Publisher, Works, Excel, Equation Editor) is
    refused. The DIFAT chain is followed only until the declared number of FAT
    sectors is found.
  - **ODF**: `mimetype`, read byte for byte, and the manifest decide the family.
    A manifest whose root entry names another type is refused, and an
    `encryption-data` element means `password-protected`.
  The gate runs in a thread and has no deadline of its own. Every read and loop
  in it is bounded by size instead.
- **Not published, and authenticated.** No `publish-on-web` binding, so no
  route from the internet. The ZAD baseline NetworkPolicy still admits the own
  deployment plus the router, `rig-prd-operations` and `rig-prd-backup`, so
  "same deployment" is not a boundary of one pod's neighbours. That is why
  basic auth (`--api-enable-basic-auth`) is required: the image does not start
  without `GOTENBERG_API_BASIC_AUTH_USERNAME`/`_PASSWORD`, and in production
  the backend keeps the preview off, with one ERROR in the log, unless
  `WAGGLE_DOCUMENT_CONVERTER_USERNAME`/`_PASSWORD` are both set.
  `/health` stays open for the probe.
- **Egress is open at the network level.** The ZAD baseline NetworkPolicy
  lets every pod of the deployment reach the internet on TCP 80/443 (the
  cluster's own pod and service ranges excepted), the other pods of the
  deployment on any port, so Waggle's backend and frontend, the PostgreSQL
  pods in the namespace on 5432, and the platform's shared services
  (PostgreSQL, Redis, object storage, the Operations Manager) on their ports.
  A project cannot narrow that per component: its own policies only add
  access. So Gotenberg's flags are the only control over what a document
  makes LibreOffice request, and nothing on the network stops a converter
  that has been taken over. It holds no credentials for any of those
  services. The flags in the image's CMD
  (`containers/converter/Containerfile`), each checked against `gotenberg
  --help` of the pinned version:
  - `--outbound-deny=all`: nothing Gotenberg or LibreOffice requests leaves
    the container, so a document reaches no address and no name.
  - `--api-disable=chromium,convert,pdf,stages,webhook,download-from`: only
    `/forms/libreoffice/convert` exists, and it only converts. The Chromium,
    `/forms/convert` and `/forms/pdf` routes answer 404, a `stages` field is
    refused, the converter fetches nothing on a caller's behalf and calls
    nothing back.
  - `--api-enable-basic-auth`, as above.
  - `--api-timeout=20s`, `--api-body-limit=21MB` (decimal, above the backend's
    20 MiB plus the multipart envelope), `--libreoffice-max-queue-size=2`.
  - `--libreoffice-restart-after=1`: every conversion gets a fresh
    LibreOffice, so a hostile file's resource use and LibreOffice's own state
    are bounded to its own 20 s and cannot starve or poison the next one. It
    does not contain code execution: a compromise that has left the `soffice`
    process persists in the container, and sees later uploads, until the pod
    restarts.
  - `--libreoffice-idle-shutdown-timeout=5m`, `--log-std-format=json`.

  Macros do not run: Gotenberg runs them only under
  `--libreoffice-enable-macros`, which the image does not set, and the contract
  test checks that a macro bound to the load event does not fire. Memory:
  `--libreoffice-max-memory` is left unset, so Gotenberg guards the container's
  own limit (on cgroup v2): it stops LibreOffice when the container comes within a 24th of
  that limit (128 MiB to 512 MiB) and answers 422, which the backend shows as
  `too-large`. One runaway conversion fails alone instead of getting the
  container OOM-killed. The guard follows whatever limit the container has, so
  a limit the platform lowered refuses ordinary documents the same way
  ([deployment.md](deployment.md), "Service: `converter`").

  **Residual risk.** Up to Gotenberg 9.16 the converter could be made to embed
  a raster image from its own filesystem in the PDF: HTML that a Word file
  pulls in through an `altChunk` could name the image by a `file:` URL, and no
  flag closed that. We reported it on 22 December 2026. Gotenberg fixed it in
  9.17.0 and published it as
  [GHSA-595p-6825-cw85](https://github.com/gotenberg/gotenberg/security/advisories/GHSA-595p-6825-cw85).
  The gate keeps refusing every `altChunk`, and the contract test checks that
  the three forms we knew load nothing. What it reached was a raster image
  LibreOffice can decode on a filesystem that holds the public image and one
  document at a time. The contract test shows that text files,
  `/proc/self/environ` (which carries the basic-auth password in soffice's
  environment) and an HTTP canary are not reached through this or any other
  tested route. An SVG picture that points at a local file was a second such
  route, in docx, pptx and odt, on Gotenberg 8.39 (LibreOffice 26.8.1). On the
  pinned image it loads nothing, which the contract test checks, and the gate
  keeps refusing it. That the gate refuses every form we have seen work is not a
  proof that no other form exists.

  LibreOffice can also load a workbook embedded in a Word or RTF file, although
  the gate refuses workbooks themselves. Its XLSX import had a memory-safety bug
  that let a file run code
  ([GHSA-84jm-m229-j23p](https://github.com/gotenberg/gotenberg/security/advisories/GHSA-84jm-m229-j23p)),
  fixed in the LibreOffice of Gotenberg 9.18.1.

  `containers/converter/contract/contract_test.py` checks the behaviour these
  flags buy against the built image, in CI, including that the image's own CMD
  exits without starting when the basic-auth credentials are missing or empty.
  It cannot observe egress to a public address (a canary on the converter's
  loopback only sees private addresses). There the deny flag rests on a manual
  check: on 9.17.1 it refused the stylesheet of an HTML upload on a public
  host (since 9.18.1 LibreOffice no longer loads linked stylesheets), and a Word
  document's remote image was refused before it, by a rule Gotenberg applies to
  office documents by itself.
- **Bounded.** A 20 MiB source limit (checked from Mattermost's Content-Length
  and again while streaming, before anything reaches the converter), and at
  most 64 MiB of PDF back, which must start with `%PDF-` and arrive
  uncompressed: a compressed answer is refused unread, because decoding runs
  ahead of the cap. One preview per user at a time: a second request while the
  first runs gets `busy` at once. The fetch runs in one of two fetch slots and
  the conversion in the backend's one converter slot. Each waits at most 5 s
  and then gets `busy`, and a fetch slot is held until the converter slot is
  taken, so at most three source documents are in memory. A user whose own
  Mattermost server trickles the file therefore holds one fetch slot, not the
  converter. Two overall deadlines bound the slots, because httpx times every
  read on its own: the Mattermost fetch has 20 s in total, over connect,
  headers and the whole body (on expiry the plain 502 `mattermost unreachable`,
  as for a transport error), and the converter call has 25 s in total
  (`timeout`, 504). Gotenberg's own `--api-timeout=20s` normally answers first,
  with a 503 that also maps to `timeout`. The route checks whether the client
  has gone after it gets a fetch slot and again before the conversion. A
  request that left is not converted (499, outcome `disconnected`). The
  container has a CPU and memory limit, and the route allows 20 requests per
  minute per user.
- **No compressed source.** The fetch asks Mattermost for `Accept-Encoding:
  identity`, and a response that still carries any other `Content-Encoding` is
  refused with the plain 502 `mattermost error` before its body is read, so the
  20 MiB cap counts bytes as they arrive. The plain byte proxy (`/file/...`) is
  unchanged.
- **Pinned and patched.** The image is pinned on tag and digest in one place,
  the Containerfile, and Dependabot moves it with each Gotenberg release.
  Gotenberg fixes security issues in its latest release only, and released
  seven times between 1 and 17 December 2026, so an old pin is an unpatched
  one: the 8.x line this started on never got the fix for GHSA-3v3v-7mvv-p8cw,
  a signed document whose requests pass every deny flag. The
  converter workflow runs the contract test and a trivy gate on every change,
  which fails on a fixable CRITICAL finding. The nightly scan of the deployed
  image (`:production`) also fails on a fixable HIGH one. LibreOffice in the
  image is a Debian backports package that trivy may not match against
  advisories, so the Gotenberg release is the signal to follow.
- **Errors are typed.** A preview that cannot be made is an RFC 9457 problem
  `/problems/document-preview/<code>` (`not-available`, `too-large`,
  `not-supported`, `not-a-document`, `password-protected`, `cannot-convert`,
  `busy`, `unavailable`, `timeout`, `converter-error`) with a Dutch `detail` and
  no converter output. A navigation request (`Sec-Fetch-Dest: document`, from
  the tab a phone or tablet opens, or from "Nieuw tabblad") gets a small HTML
  page instead: every value escaped, no CSS or script, a link to download the
  original. Mattermost's own errors stay plain. In particular a linked token
  that no longer works is a 401 `token invalid`, which the frontend tells apart
  from an expired Waggle session and answers with a reconnect message instead of
  the login page.

Where the filename travels. The converter never sees it. The in-modal fetch uses
the constant `voorbeeld.pdf` as its URL segment, so the name is not in the
ingress log from there. It still travels in Mattermost's own name for the PDF's
`Content-Disposition`, and in the URLs of the phone tab and "Nieuw tabblad"
(below) and the download link of the error page, which keep the real name
because the browser's PDF viewer titles itself after it. The pod log is not free
of it: every line carries the request context (`request_id`, `method`, `path`,
`origin`), and `path` holds the file id and, for the phone tab and "Nieuw
tabblad", the name as `.pdf`. The `document_preview` line's own fields are
outcome, extension, size bucket and timings. The pod's `request` line logs the
same path with the pseudonymous user id under the same `request_id`
([privacy.md](privacy.md#document-previews)).

Residual risks, accepted:

- **A compromised converter** sees the documents converted after it until the
  pod restarts, and with open egress could send them out.
  `--libreoffice-restart-after=1` bounds LibreOffice's own state and resource
  use to one file. It does not contain code execution (see the flag above). The
  deny flag narrows the egress. Neither removes the risk.
- **The hop to the converter is plain HTTP with basic auth.** The backend calls
  `http://productie-converter:3000` inside the cluster, so the document bytes
  and the credentials cross the cluster network unencrypted. What limits it:
  the component has no `publish-on-web` binding and so no route from outside,
  its name resolves only inside the cluster, and the NetworkPolicy admits the
  own deployment plus the router, `rig-prd-operations` and `rig-prd-backup`
  (see above), so basic auth is what stands between the converter and those
  neighbours, and nothing protects the hop from a party on the cluster
  network itself. Gotenberg can serve TLS
  (`--api-tls-cert-file`, `--api-tls-key-file`), but that needs a certificate
  the backend trusts, which this deployment does not provide.

The preview being optional is part of the design: without
`WAGGLE_DOCUMENT_CONVERTER_URL` (or, in production, without both credentials)
the route answers 404, `/api/auth/me` does not announce the feature and the
file card downloads, as it always did. Staging runs no converter.

Source: `backend/waggle/services/document_preview.py`,
`backend/waggle/services/office_sniff.py`, `mm_file_pdf_preview` in
`backend/waggle/api/mm_avatar.py`, `containers/converter/`,
`frontend/src/components/attachments/OfficePreviewModal.vue`.

## Response caching, browser storage and access logs

What leaves the backend can outlive the session on the client, and request
lines outlive it at the edge. Three rules keep those surfaces small:

- **`Cache-Control: no-store` is the default for every `/api` response**
  (set in the middleware when a route sets nothing itself). The byte-proxy is
  the deliberate exception: inline raster images cache for an hour, avatars
  for a day, custom emoji for seven days - all `private`. Documents, video,
  forced downloads, the HTML preview and converted office documents are
  `no-store`. A converted PDF is kept only as a blob URL in the tab's memory,
  capped at 50 MB and dropped, per tab, on logout and when that tab finds the
  Waggle session gone.
- **User-typed text never travels in a query string.** Mention-candidates,
  resolve-mentions and people search are POST with the text in the body.
  Rationale: uvicorn's access log and the ZAD ingress both record request
  lines verbatim, and the ingress log is outside our reach. The production
  image runs uvicorn with `--no-access-log`; the edge still records request
  lines, which is why the body rule matters more than the local flag. One
  accepted exception: the PDF preview keeps the real filename as its URL
  path segment - the browser's built-in viewer titles itself after that
  segment and nothing else, and showing the real name there weighs heavier
  than keeping filenames out of the edge log. A converted office document's
  in-modal fetch is not one: it uses `voorbeeld.pdf`.
- **Logout and session expiry sweep the browser's own traces**: the TanStack
  query cache, the mention cache, the local copy of a card reply's draft,
  per-card visibility keys and the recent-mention/emoji lists. Theme and layout
  preferences stay (theme rehydrates from the settings table). The logout
  response additionally sends `Clear-Site-Data: "cache", "storage"`, which
  purges the origin's HTTP disk cache and DOM storage in Chromium and
  Firefox; elsewhere the JS sweep and the one-hour image ceiling bound what
  remains.

The pod keeps its own scrubbed request log: one INFO line per API request
(health probes excepted) with request id, method, path, status, duration and
the pseudonymous user/session ids - no query strings, no client IP. The same
middleware stamps `oidc_sessions.last_seen_at` at most once a minute, so
incident reconstruction can go from a login's audit event to its session to
every request line without a raw address in our own logs.

**Shared workstations are in scope.** The concrete scenario: a flexplek
machine with one browser profile. Without these rules, a colleague opening
the browser after you could read the local copies of your unsent card
replies, and the disk cache would serve them your attachment bytes for a day without
any request reaching the server (the cache is keyed on the URL alone). The
no-store defaults, the one-hour image ceiling and the logout sweep bound that
exposure; on a machine left without logging out, what remains is bounded by
the image-cache lifetime, which is why documents never cache at all.

Source: `backend/waggle/api/middleware.py`, `backend/waggle/api/mm_avatar.py`,
`frontend/src/lib/localTraces.ts`, `containers/backend/Containerfile`.

## Retention periods (data minimisation)

Two columns on `settings` decide what disappears automatically:
`retention_finished_posts_days` and `retention_completed_cards_days`. Both are
set to 30, 90, 180, 365 or empty; empty means that category is not cleaned up.
The period is therefore a **user setting**, not an env var.

- New accounts default to 90 days.
- Accounts predating the migration are **off**. That is a deliberate choice: the
  first nightly cleanup would otherwise have wiped years of archive before
  anyone had seen the setting. Those users get a one-off message offering to
  switch to 90 days after all.

The daily `retention_sweep` deletes, per user:

- finished outgoing messages (sent, cancelled, failed) including their
  attachments;
- completed and read cards, but only those without a note and without a still
  live outgoing message (a draft attached to that card would otherwise cascade
  along).

What disappears at **no age at all**: drafts, and cards with a note. That is
unfinished or self-added work. A card that still owes Mattermost an unsave
(`cleanup_status` pending, running or failed) is not cleaned up either, so that
obligation does not quietly vanish.

The sweep also runs with `WAGGLE_DRY_RUN=1`: privacy-driven deletion is an
obligation, not a write action towards Mattermost - the same rule as for
`audit_purge`. The loop appears as `retention_sweep` in `/api/health`.

Source: `backend/waggle/services/retention_service.py` +
`backend/waggle/services/cleanup_runner.py:run_retention_sweep_once`.

## Audit trail

The `audit_events` SQL table logs:

- Login, logout, account deletion and acceptance of the terms
  (`account_login`, `account_logout`, `account_deleted`, `terms_accepted`)
- Connecting and disconnecting a Mattermost token (`mm_token_connected`,
  `mm_token_removed`) - metadata only, never the token itself
- Export and import of one's own data (`data_export`, `data_import_replace`,
  `data_import_merge`)
- Attachments leaving for Mattermost (`outgoing_attachment_sent`) and uploads
  that hit the quota (`outgoing_attachment_quota`)
- Automatically cleaned-up rows (`retention_purged`) - only the counts per
  category, no content
- Refused logins (`login_failed`) - the reason (`token_exchange`,
  `no_id_token`, `jwks_unavailable`, `id_token_invalid`) and the origin, never
  an actor: the subject inside an id_token that failed validation is
  attacker-controlled. Throttled to one row per reason and origin per five
  minutes; every attempt still reaches the log
- Back-channel logouts from the identity provider (`backchannel_logout`) -
  outcome, whether it matched on `sid` or `sub`, and how many sessions it
  deleted
- Use of an admin utility (`admin_key_rotation`) - the counts per column family
  and whether the rotation finished; `user_id` is null, the CLI has no web user

Source: `backend/waggle/models/audit_event.py:AuditEventType`.

Retention is per kind of record, and the nightly `audit_purge` loop runs one
delete per bucket. Which bucket an event type falls in is stated by hand in
`AUDIT_RETENTION_BUCKET` next to the enum, so a new type cannot inherit a
window by accident; a test fails while one is unassigned.

- Use of a system utility (`admin_key_rotation`): 180 days
  (`WAGGLE_AUDIT_UTILITY_RETENTION_DAYS`), covering the six months BIO2
  8.18.02 asks for.
- Everything else: 90 days (`WAGGLE_AUDIT_RETENTION_DAYS`).

The 90 days is a risk-based choice under BIO2 8.15.04, not a default we
inherited: it is long enough to reconstruct the account and token history
behind an incident reported in the usual weeks-to-months window, while an
attacker who dwells longer than that shows up in the platform's own logs and
in Keycloak rather than here - this table holds account-level events for a
single-tenant app, not network or SIEM telemetry, so keeping it longer adds
personal data without adding much detection.

`ip_hash` is an HMAC of the client address under `waggle-iphash-v1`, so two
events from one address correlate without the address being stored. Rows
predating that domain carry the older `sha256(ip:secret)` digest and stop
correlating with newer ones; re-hashing would need the raw addresses, which
are exactly what is not kept.

### The client address

The router in front of the pod appends its own `X-Forwarded-For` line after
the client's, so the real peer reaches the pod as the rightmost entry (see
[zad-platform.md](zad-platform.md) §1). Waggle takes exactly that entry:
uvicorn's own proxy handling is off, and `WAGGLE_TRUSTED_PROXY_HOPS=1` makes
the app read the entry one hop from the right, whatever the caller put to its
left.

Verified on staging (2026-09-24) and production (2026-09-25) through the rate
limiter on `GET /api/auth/callback`: requests with different forged headers
share one bucket, and a second network gets a bucket of its own. The check is
on the go-live checklist in [deployment.md](deployment.md).

What the address is worth: the peer as the router sees it. Everyone behind one
NAT or VPN exit shares it, and a caller with many sources has many. Within
that, it is no longer the caller's to choose, so:

- The pre-login rate limiter's IP fallback holds per source address.
- The login-failure audit throttle keys on the reason and the origin, so one
  source failing cannot hide another behind its window. The row carries
  `ip_hash` and `occurrences_this_process`, the failures that row stands for
  (per process: a restart or a second replica counts its own).

What still bounds the two cookie-less endpoints against a caller with many
sources is the work they refuse to do. `GET /api/auth/callback` resolves the
state against the `waggle_oidc_state` cookie before anything leaves the pod, so
a callback without one fails locally and never reaches Keycloak. `POST
/api/auth/backchannel-logout` checks the token's issuer, `events`, `jti`,
absent `nonce`, `iat` and size unverified, and refuses an already-seen `jti`,
before spending a signature verification. Everything behind a session cookie
keys on the user and is unaffected.

This holds only while the platform keeps one appending proxy in front of the
pod: `IfNone`, `Never` or an extra proxy each break it, silently (table in
zad-platform.md §1). Until the fix, ZAD ran uvicorn with
`--forwarded-allow-ips=*`, which returns the leftmost entry, the one the caller
wrote; [WDR-0010](wdr/0010-client-address-is-not-evidence.md) records what that
cost and how it was measured wrong at first.

### What is logged and not audited

A refusal a caller can produce at will stays in the pod log: a rejected
`Origin` or `Sec-Fetch-Site` (`csrf_blocked`), a rate-limit hit
(`rate_limit_exceeded`), a stale or forged session cookie
(`session_refused`), and an SSRF-blocked server URL (`ssrf_blocked`, host
only). An audit row per refusal would let an unauthenticated flood write a row
per request on a tenant table - the denial of service the rate limiter exists
to prevent.

Session revalidation logs on the same terms: `session_revoked` when Keycloak
refuses the refresh token, `oidc_revalidation` (result `degraded`) while
Keycloak cannot be reached. Neither gets a row - the first is already visible
as the session disappearing, the second is an availability signal, not a
security-relevant operation.

Each line carries the action, object, result, a short reason, the actor where
one is known, the `origin` bound by the request middleware and the pipeline's
UTC timestamp. Credentials, tokens and full URLs never appear.

Source: `backend/waggle/security_events.py`.

### Log inventory

Which logs Waggle generates (BIO2 8.15.03), and who enforces their retention:

| Stream | Contains | Retention | Enforced by |
|---|---|---|---|
| Pod stdout/stderr - structlog JSON | Request lines (method, path, status, duration, `request_id`, pseudonymous user/session ids), security events, the `document_preview` and `office_download` lines (outcome, extension, size bucket, timings, plus the request context, whose `path` holds the file id and, for the phone tab and "Nieuw tabblad", the name as `.pdf`), background-loop lines, tracebacks. Redacted per "PII redaction in logging" | Not set by Waggle | Platform (ZAD) - not documented on our side |
| `audit_events` table | Security-relevant operations per the list above: type, UTC timestamp, `user_id`, `ip_hash` (the router-appended address, see above), a small `detail_json` | 90 days, 180 for utility use | App (`audit_purge` loop) |
| `sync_logs` table | Sync and cleanup diagnostics (counts, outcomes), no message content | 90 days (`WAGGLE_SYNC_LOG_RETENTION_DAYS`) | App (same loop) |

Waggle does not forward to a SIEM and does not manage the platform's log
storage, rotation or access control; what happens to the pod stream after it
leaves the container is ZAD's, and is not described here.

## Further references

- `docs/deployment.md` - deploy runbook and go-live checklist
- `docs/zad-platform.md` - platform findings and open questions with ZAD
- `docs/wdr/` - decision records, including the NL GOV OAuth deviation
- `SECURITY.md` - CVD policy
- `CONTRIBUTING.md` - secure coding conventions
- `.github/workflows/security-scan.yaml` - CI scans
- `backend/waggle/crypto.py` - all crypto primitives
- `backend/waggle/integrations/oidc.py` - OIDC validation
- `containers/frontend/default.conf` - frontend CSP + headers
