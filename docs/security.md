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
- **Off the request path**: the outgoing queue (`scheduled_runner`) and the
  status planner (`planned_status_runner`) run without a user and do not have
  that guard rail. There, isolation is a *database
  guarantee*. `outgoing_posts` has composite foreign keys to `cards(id,
  user_id)` and `connected_accounts(id, user_id)`: a row cannot hang off someone
  else's card, and the account whose token sends the row is, by constraint, an
  account belonging to the owner of that row. The runner reads its sender from
  the row, never from the card. `planned_statuses` has the same key to
  `connected_accounts(id, user_id)`.

What falls **outside** the scope: advanced DoS protection (the ZAD ingress
handles rate limiting at the network level) and targeted attacks on ZAD
infrastructure.

## Crypto primitives

### HKDF domain separation

The raw `WAGGLE_SECRET_KEY` is **never** used directly. Every crypto context
derives its own key through HKDF-SHA256 with a unique domain string. Ten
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
| `waggle-plannedstatus-v1` | Fernet key for `planned_statuses.text` at rest |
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
- The user's own sidebar arrangement (`GET /api/mm/sidebar`): 60/minute
- Searching Mattermost (`POST /api/mm/search`): 60/minute. The search page
  asks once per linked server, and searches by itself while you type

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
  handlers in `sync_runner`, `scheduled_runner`, `planned_status_runner` and
  `cleanup_runner` log the exception. Two independent guards: those handlers pass the exception through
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
frame-src 'self';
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

Plus `trivy image` in the `_container-build` workflow against the built images,
before the push to the registry, and `gitleaks` over the full history of HEAD in
the `pre-commit` job of `ci.yml`.

`trivy fs` and `trivy image` fail on a HIGH or CRITICAL finding that has a fix
(`--ignore-unfixed`). The images are scanned when they are built (PRs, pushes
to `beta`, tags), and the nightly and manual runs scan the newest release's
images again (`image-scan`, pulled from `ghcr.io`), so an advisory published
after a release turns the scan red. A new release clears it.

Tool versions are pinned: `trivy` by image digest in
`.github/images/Containerfile`, `uv` in `containers/backend/Containerfile`,
and `bandit` and `pre-commit` through the `ci` group in `uv.lock`. Dependabot
(`.github/dependabot.yml`) raises weekly PRs for version bumps and daily ones
for container images. It holds a new release back for three days, except for a
security fix. `@nldd/design-system` is left out: the design system raises that
PR itself, and nothing holds it back, so check the age of the release before
merging. Transitive Python dependencies move along with them. Transitive npm
dependencies move for a security fix only.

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
`cards.source_data`, `cards.notes`, `outgoing_posts.content` and
`planned_statuses.text` - is Fernet-encrypted application-side under its own
HKDF domain (`waggle-cardcontent-v1`, `waggle-outgoing-v1`,
`waggle-plannedstatus-v1`), stored as bytea. A database dump, backup or
SQL-injection read therefore yields no message text, no notes, no unsent
drafts and no status text. The trade: SQL cannot filter on these columns,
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

Of the two, only the channel panel carries a rate limit, at 60 per minute per
user. The thread panel does not, because it makes one request per card you open,
where the channel panel paginates on click and has no ceiling of its own. A
window request fans out to five Mattermost calls, so the limit is a brake on a
runaway loop rather than a quota: it sits far enough above deliberate clicking
that paging back through a channel cannot reach it.

Placing a reaction is allowed on any message in the card's channel, not only
within its thread, because a context message has to be reactable too. That takes
the reach from "messages in threads of your cards" to "messages in channels where
you have a card". Your own token can already reach those messages through
Mattermost itself; the difference only counts for a hijacked session, which the
session cookie, the Origin check and the same rate limit stand against.

The channel page (`/kanalen`) is a third reader, and not tied to a card: it
fetches the messages of any channel or conversation you are a member of, by
default the newest 30 and 30 more per step, back (`before_id`) or forward
(`after_id`). `around_id` opens the channel at one message, with up to 30 on
either side. A message that is deleted, unreadable or in another channel than
the one named answers 404 `message not found`, the same as one that does not
exist. Pass-through like the panels, and looking is read-only: no read it makes
moves a Mattermost read cursor, so a channel stays as unread as it was
(`kanaal.spec.ts` fails on any write made while looking around). The channel id
is checked against your own memberships before any other lookup names it, and a
channel you are not in answers 404, the same as one that does not exist. It
carries the 60 per minute limit too.

Writing on that page is the "Nieuw bericht" send, addressed to the open
channel. Mattermost marks a channel as viewed for whoever posts a message of
their own in it (`CreatePostAsUser` in `app/post.go`), so sending there ends
the unread state. Looking does not.

That takes the reach of a hijacked session from channels holding a card or an
unread message to every channel of that user, back to its first message. The
token could always read those. The session cookie, the Origin check and the
rate limit are what stand in between. The page's own address carries the
account and channel id, and the message id when it opens at a message, so the
edge's request log shows which channel was opened on a page load too, not only
in the API path.

Search (`/zoeken`, `POST /api/mm/search`) is the fourth reader and the widest:
one request searches every channel and conversation you are in on one linked
server, archived channels included unless you leave them out.

- **What goes to Mattermost**: the words you typed, with the filters added as
  Mattermost's own modifiers (usernames, channel ids, days), in the body of
  `POST /posts/search`. A channel name typed behind `in:` is replaced by the
  ids of your own channels of that name: Mattermost resolves a name within one
  team only, and this search covers all of them. When a search finds nothing,
  a second query without your words can follow, to tell "no hits" from a server
  that finds nothing at all.
- **Other word forms**: unless "Zoek precies wat ik typ" is on, Waggle adds the
  other Dutch forms of each typed word (a plural, a conjugation, a missing
  accent). It makes them itself, by rule (`backend/waggle/word_forms.py`):
  there is no dictionary service and nothing leaves Waggle for it. The forms go
  to Mattermost as extra search words, any of which may match. One search then
  costs Mattermost up to four queries where it was one: the words as typed, and
  one for each of at most three words with its forms. For older hits each can
  be asked twice, so eight at most, and the control query stays one. With
  several words, whether a hit that only the forms brought matches the whole
  search is decided in Waggle, in memory, on the messages Mattermost returned.
- **What comes back**: at most 100 messages for each query Mattermost is
  asked, shaped like the channel page's, with the name of each channel and the
  card you already have for a message. Older hits are a new request that
  searches further back.
- **Membership**: a channel you filter on is checked against your memberships
  before the search, and answers 404 when you are not in it. The answer is
  filtered again: a hit in a channel you are not a member of, or one that is
  deleted, is dropped, whatever Mattermost returned.
- **Nothing is stored**: no index, no search history, no copy of a hit. The
  server remembers for ten minutes, in memory, that searching worked for an
  account, not what was searched. The browser holds the words and the hits in
  the page's memory only.
- **The words are never logged**: they travel in a request body, and a failed
  search surfaces as an error of our own that does not show the request. The
  same holds for the forms made from them.
- **Not in the audit trail**: without the words a row would say little, and it
  would record per employee when they search. Opening a channel shows the same
  messages and leaves no row either.

For a hijacked session this adds speed, not reach: the same messages were
already readable channel by channel, but a search finds the sensitive one at
once. The session cookie, the Origin check and the 60 per minute limit stand in
between.

Mattermost can record these reads itself. With post delivery tracking switched
on (a feature flag plus a setting, both off by default), the server writes an
audit record per message of someone else it hands out over the REST API,
naming the reader, the message and the channel. It does so only in the
channels it is set to track, and never in a direct or group conversation.
Reads by Waggle count like any other, the channel page and search hits
included. Read in the server source: `app/delivery_tracking.go`,
`api4/post.go` and `store/sqlstore/delivery_tracking_store.go`,
`mattermost/mattermost` master at `0d64fc2f7` on 2026-12-23.

A search goes further than that. The server's ordinary audit log, also off by
default, can record each search with the search terms in it (`searchPosts` in
`api4/post.go` and `SearchParameter.Auditable` in `model/post.go`, v12.2.1). So
what Waggle keeps out of its own logs can still be in Mattermost's, as it would
be for a search in Mattermost's own app. The word forms Waggle adds are search
terms like any other there: they stand in that log under your name, in as many
records as Waggle made queries.

Source: `backend/waggle/api/mm_context.py`, `backend/waggle/api/mm_thread.py`,
`backend/waggle/api/mm_channels.py`, `backend/waggle/api/mm_search.py`,
`backend/waggle/search_widening.py` and
`_assert_post_in_card_channel` in `backend/waggle/api/reactions.py`.

## Response caching, browser storage and access logs

What leaves the backend can outlive the session on the client, and request
lines outlive it at the edge. Three rules keep those surfaces small:

- **`Cache-Control: no-store` is the default for every `/api` response**
  (set in the middleware when a route sets nothing itself). The byte-proxy is
  the deliberate exception: inline raster images cache for an hour, avatars
  for a day, custom emoji for seven days - all `private`. Documents, video,
  forced downloads and the HTML preview are `no-store`.
- **User-typed text never travels in a query string.** Mention-candidates,
  resolve-mentions, people search and message search are POST with the text in
  the body.
  Rationale: uvicorn's access log and the ZAD ingress both record request
  lines verbatim, and the ingress log is outside our reach. The production
  image runs uvicorn with `--no-access-log`; the edge still records request
  lines, which is why the body rule matters more than the local flag. One
  accepted exception: the PDF preview keeps the real filename as its URL
  path segment - the browser's built-in viewer titles itself after that
  segment and nothing else, and showing the real name there weighs heavier
  than keeping filenames out of the edge log.
- **Logout and session expiry sweep the browser's own traces**: the TanStack
  query cache, the mention cache, the local copy of a card reply's draft and
  of a message being written on a channel page, per-card visibility keys and
  the recent-mention/emoji lists. A field that still holds text at that moment
  writes no copy back, not on the way out of the page either. Theme and layout
  preferences stay (theme rehydrates from the settings table). They name a
  server, a team or a sidebar category by its id only, as in the folded
  categories of the channel list.
  The logout response additionally sends `Clear-Site-Data: "cache", "storage"`, which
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
the image-cache lifetime, which is why documents never cache at all. Deleting
the account sweeps the same traces and sends the same header as logging out.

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
| Pod stdout/stderr - structlog JSON | Request lines (method, path, status, duration, `request_id`, pseudonymous user/session ids), security events, background-loop lines, tracebacks. Redacted per "PII redaction in logging" | Not set by Waggle | Platform (ZAD) - not documented on our side |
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
