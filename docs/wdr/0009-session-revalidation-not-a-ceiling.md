# WDR-0009: A session is re-checked at Keycloak, not capped by a clock

- **Status**: Accepted
- **Date**: 2026-09-20

## Context

A Waggle session was bounded by one thing: the session cookie, a 7-day sliding
window (`WAGGLE_COOKIE_MAX_AGE`). After the OIDC login completed, the app never
spoke to Keycloak again. So a user an admin disabled or deleted kept full access
until the cookie went idle, with every request served from a signature over a
cookie Keycloak has no say in.

The push path does not close that. Keycloak sends a back-channel logout when a
session ends through an explicit sign-out, and stays silent for a disable or a
delete; `docs/security.md` ("What bounds a live session") records the Keycloak 26
behaviour per admin action, verified against the docs and the source.

An earlier version of this work added an absolute 14-day ceiling on top of the
sliding cookie. That was dropped. Mattermost, the application Waggle mirrors and
sits beside all day, does not expire an active session either:
`ExtendSessionLengthWithActivity` is on by default and the window is 30 idle
days. A ceiling logs out the people who are working and leaves the actual gap -
a revoked account still holding a valid cookie - exactly where it was.

The realm's SSO Session Max is 10 hours, so an ordinary refresh token dies
within the day and cannot carry a check that has to still work tomorrow.
`offline_access` is an optional client scope on this realm with the role
assigned and consent off, and an offline token is not subject to SSO Session
Max: a 30-day idle window, no consent screen, and a provider that does not grant
it simply degrades the session to cookie-only, which is what every session was
before.

## Decision

Ask Keycloak, on a schedule, instead of guessing from a clock. Login requests
`offline_access`, and the request path presents the stored refresh token to the
token endpoint at most once per session per
`WAGGLE_OIDC_REVALIDATE_INTERVAL_SECONDS` (default 300). `invalid_grant` deletes
the `oidc_sessions` row and refuses the request. No absolute ceiling is applied.

Two details are deliberate. A Keycloak that cannot be reached is not a Keycloak
that said no: an outage is tolerated for `WAGGLE_OIDC_REVALIDATE_GRACE_SECONDS`
(default 24 hours) and never deletes a session row, because the alternative is
taking Waggle down with the identity provider. And a successful revalidation
writes nothing: this realm has Revoke Refresh Token off, so the stored token
stays the valid one.

## Consequences

- A long-lived credential now sits in our database. The offline refresh token is
  encrypted at rest under its own HKDF domain (`waggle-oidc-refresh-v1`) and the
  idle-session sweep deletes the row once no cookie can reach it, but the window
  in which a database compromise yields usable Keycloak credentials is 30 days
  rather than 10 hours.
- The last-validated timestamp is per process, like the `jti` cache. Each replica
  asks on its own schedule: one call per interval per replica, not per cluster.
- During a Keycloak outage a revoked session can keep running for up to the grace
  window. Someone who can cut the pod off from Keycloak can stretch a revoked
  session by a day.
- The check only sees what the realm itself knows. The realm brokers SSO-Rijk and
  imports the user locally, and the refresh grant reads that local `enabled` flag
  without asking upstream, so a disable at SSO-Rijk does not reach us. It blocks
  the next interactive login and nothing else.
- Sessions still have no upper bound. Someone who uses Waggle every day stays
  logged in indefinitely, which is the behaviour, not an oversight.

## Revisit when

- The realm's session settings change: SSO Session Max, the offline-session idle
  window, or `offline_access` no longer being granted here.
- Revoke Refresh Token is switched on. A successful refresh then returns a new
  token and the old one stops working, so revalidation must start storing what it
  gets back instead of writing nothing.
- The platform gains a path from SSO-Rijk to the realm, at which point the check
  covers a closed central account too and the gap above closes on its own.
