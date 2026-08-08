# WDR-0002: Path-based ingress instead of a frontend proxy

- **Status**: Accepted
- **Date**: 2026-05-11

## Context

Waggle ships two containers: an nginx serving the SPA and a FastAPI backend. The
browser has to reach both. Two ways to arrange that:

1. The frontend container `proxy_pass`es `/api/*` to the backend, and the
   platform sees one component.
2. The platform routes on path to two components on one hostname.

ZAD supports the second: its Operations Manager UI accepts multiple paths per
ingress (`features/multi-path-ingress.md`), and its HAProxy router does the
routing.

## Decision

Use multi-path ingress. Both components hang off the same ingress hostname:

```yaml
components:
  - name: backend
    publish-on-web: true
    path:
      - match: "/api"
  - name: frontend
    publish-on-web: true
    path:
      - match: "/"
```

## Consequences

- One origin for the browser, so the CSP stays `connect-src 'self'` with no
  exceptions, and the backend needs no CORS configuration for an external host.
- One fewer network hop and one fewer piece of configuration to keep correct.
- The frontend container has no knowledge of the backend at all; its nginx
  config is static, with no template substitution at startup.
- The cost is a dependency on a platform feature. Anywhere without path-based
  routing, Waggle does not work as-is - deploying it elsewhere means adding the
  proxy back.
- Dev parity needs a separate mechanism: locally the backend serves the built
  SPA itself through `WAGGLE_STATIC_DIR` (`just preview`), so nobody has to run
  an ingress simulator. That means the local topology is deliberately *not* the
  production topology.

## Revisit when

Waggle has to run on a platform without path-based ingress, or the SPA needs to
talk to an origin other than its own.
