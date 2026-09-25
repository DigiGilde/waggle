# WDR-0010: The client address is an indication, not evidence

- **Status**: Superseded by [WDR-0013](0013-client-address-keys-the-audit-throttle.md)
- **Date**: 2026-09-20, corrected 2026-09-23

## Context

The router in front of the pod appends its own `X-Forwarded-For` line after the
one the client sent, holding the real peer (`option forwardfor` under the
OpenShift default `Append` policy; confirmed by the platform team). The real
address does reach the pod, as the rightmost entry.

Waggle picked the wrong one. ZAD set `WAGGLE_FORWARDED_ALLOW_IPS=*`, and under
`*` uvicorn returns the leftmost entry of the joined lines: the one the caller
wrote. uvicorn picks the router's entry only when given the router's source
range, and the platform team cannot give one: the router pods sit on the cluster
pod network. Measurement and details: [zad-platform.md](../zad-platform.md) §1.

The first version of this record, from a probe on staging on 2026-09-20, said
the router appended nothing. The probe read the header with Starlette's
`request.headers.get()`, which returns only the first of several lines, so the
router's line never showed.

While the address was the caller's, that undermined two things Waggle had built
on it: `audit_events.origin` and `ip_hash`, and the rate limiter's IP fallback on
the endpoints that have no session cookie to key on.

## Decision

Count hops instead of trusting a range. uvicorn's proxy handling is off, and the
app takes the `X-Forwarded-For` and `X-Forwarded-Proto` entry
`WAGGLE_TRUSTED_PROXY_HOPS` from the right; the image sets `1`, the ZAD router.

Until that is verified on a deployment, treat the derived address as an
indication of who is calling, never as evidence. Concretely, four choices follow from that:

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

- The hop count is a promise about the platform that nothing in Waggle can
  check. The router switching to `IfNone` or `Never` hands the caller the
  address again; an extra proxy in front makes everyone share its address. Both
  look normal from inside the pod, so the platform has to announce them.
- A pod that the tenant NetworkPolicy admits can call us directly with its own
  header and be believed. A range covering the pod network would believe it too.
- Until it is verified, the `origin` field in `audit_events` cannot support an accusation.
  It groups requests that may be one caller, and rows that look unrelated may be
  one caller too. Anything read out of it is a hypothesis.
- Until it is verified, pre-login rate limiting is best effort. It slows a single naive
  caller and nothing more; what actually bounds those endpoints is the work they
  refuse to do before spending any.
- The counts are per process. A restart or a second replica starts its own, so
  they are a shape, not a total.

## Revisit when

- A deployment shows that a forged `X-Forwarded-For` no longer moves `ip_hash`,
  while a request from another network does. Then the audit throttle can key on
  the origin again. The limiter's IP fallback needs no change: it already keys on
  the address, and starts to mean something on its own.
- The platform changes its header policy or the number of proxies in front of
  the pod. That reopens the hop count itself.
