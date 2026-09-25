# WDR-0013: The client address keys the login-failure audit throttle again

- **Status**: Accepted
- **Date**: 2026-09-25
- **Supersedes**: [WDR-0010](0010-client-address-is-not-evidence.md)

## Context

WDR-0010 treated the client address as caller-chosen and said what to do once
that changed: when a forged `X-Forwarded-For` no longer moves the address while
another network does, key the audit throttle on the origin again.

Both held on staging (2026-09-24) and production (2026-09-25), measured through
the rate limiter on `GET /api/auth/callback`: requests with different forged
headers shared one bucket, and a second network got its own. The address is now
the one the router appended (`WAGGLE_TRUSTED_PROXY_HOPS=1`, see
[zad-platform.md](../zad-platform.md) §1).

## Decision

The login-failure audit throttle keys on the reason and the origin. A row
carries `ip_hash` and how many failures it stands for; the count of distinct
origins per window, which existed only to make a rotated header visible, is
gone.

The other two measures of WDR-0010 stay, for a different reason: there is still
no global rate-limit bucket, and the cookie-less endpoints still bound their own
work. A caller with many real sources multiplies any per-address limit, and
those two are what hold against it.

## Consequences

- One source failing no longer hides another behind its throttle window, and the
  `origin` on a row names the source the router saw.
- A caller with many sources writes at most one row per source per reason per
  five minutes. The throttle's in-memory table stays bounded (2048 keys).
- The address is the router's view of the peer: a shared NAT or VPN exit is one
  address. It correlates requests; it does not identify a person.
- It holds only while one appending proxy sits in front of the pod. A platform
  change to `IfNone`, `Never` or an extra proxy makes the address caller-chosen
  or shared again, and nothing in Waggle notices.

## Revisit when

The platform changes its `X-Forwarded-For` policy or the number of proxies in
front of the pod. Re-run the X-Forwarded-For check on the go-live checklist in
`docs/deployment.md` after such a change, and go back to keying on the reason if
it fails.
