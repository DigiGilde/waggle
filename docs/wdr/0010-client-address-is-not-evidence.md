# WDR-0010: The client address is an indication, not evidence

- **Status**: Accepted
- **Date**: 2026-09-20

## Context

Measured on the ZAD staging deployment on 2026-09-20 with a temporary probe
endpoint, added and removed again the same day: the router in front of the pod
forwards a client-supplied `X-Forwarded-For` unchanged and appends nothing of its
own. The real client address never enters the chain, so the address Waggle
derives is whatever the caller wrote in the header.

No `--forwarded-allow-ips` value recovers one. ZAD sets
`WAGGLE_FORWARDED_ALLOW_IPS=*` on staging today against a code default of
`127.0.0.1`, and the difference is which entry uvicorn picks out of a header that
is untrustworthy in either case.

That undermines two things Waggle had built on the address: `audit_events.origin`
and `ip_hash`, and the rate limiter's IP fallback on the endpoints that have no
session cookie to key on.

## Decision

Treat the derived address as an indication of who is calling, never as evidence.
Concretely, four choices follow from that:

- **The audit throttle keys on the refusal reason, not on the origin.** A
  rotatable key is not a throttle: one caller varying a header per request writes
  a row per attempt.
- **The row carries counts instead of values**: `occurrences_this_process` and
  `distinct_origins_this_process`, capped, rather than the addresses themselves.
  A stored address the caller chose could name an uninvolved third party as the
  source of an attack, which is worse than recording nothing.
- **No global rate-limit bucket was added.** On a cookie-less endpoint a shared
  key hands an attacker everyone else's login, which is the denial of service the
  limiter exists to prevent.
- **The expensive work behind the cookie-less endpoints is bounded instead.**
  `GET /api/auth/callback` resolves the state against the `waggle_oidc_state`
  cookie before anything leaves the pod; `POST /api/auth/backchannel-logout`
  pre-filters on issuer, `events`, `jti`, an absent `nonce`, `iat` and body size,
  and refuses a replayed `jti`, before it spends a signature verification.

## Consequences

- The `origin` field in `audit_events` cannot support an accusation. It groups
  requests that may be one caller, and rows that look unrelated may be one caller
  too. Anything read out of it is a hypothesis.
- Pre-login rate limiting is best effort. It slows a single naive caller and
  nothing more; what actually bounds those endpoints is the work they refuse to
  do before spending any.
- The counts are per process. A restart or a second replica starts its own, so
  they are a shape, not a total.
- Waggle keeps deriving and hashing an address anyway, which reads like trust it
  does not have. `docs/security.md` ("The client address is not verified") is
  what stops the next reader concluding otherwise.

## Revisit when

The router starts overwriting or appending `X-Forwarded-For`. The derived address
becomes trustworthy at that moment, and both of these go back: the audit throttle
can key on the origin again, and the limiter's IP fallback starts to mean
something. The question is with the platform team; this is the condition, not a
plan.
