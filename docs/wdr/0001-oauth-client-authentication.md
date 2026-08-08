# WDR-0001: `client_secret_basic` instead of `private_key_jwt`

- **Status**: Accepted
- **Date**: 2026-05-11

## Context

The NL GOV Assurance Profiles make asymmetric client authentication mandatory on
the token endpoint, in two places:

- [OAuth 2.0, section 3.3](https://logius-standaarden.github.io/OAuth-NL-profiel/#client-authentication):
  > "Clients with a confidential client_id MUST authenticate to the token
  > endpoint using either `private_key_jwt` ... or mutual TLS"
- [OpenID Connect 1.0, section 5.2](https://logius-standaarden.github.io/OpenID-NL-profiel/#token-endpoint):
  > "client_secret_basic and client_secret_post MUST NOT be used"

Both profiles are on the Forum Standaardisatie "comply or explain" list.

The ZAD platform authenticates its Keycloak clients with a shared secret. Its
`keycloak-additional-clients` template provisions a Kubernetes secret holding
`client-id` + `client-secret`; there is no key-pair generation and no public-key
registration anywhere in the templates or the bootstrap. Realm-side support for
`private_key_jwt` has not been confirmed for our realm.

Waggle cannot satisfy the profile unilaterally: the requirement binds both ends
of the exchange, and we own only one of them.

## Decision

Authenticate with `client_secret_basic`, and treat it as an explicit, documented
deviation rather than an oversight. The method is configurable through
`WAGGLE_OIDC_CLIENT_AUTH_METHOD` (default `client_secret`) so the switch does not
need a code change later.

## Consequences

- Waggle is knowingly non-conformant on a "comply or explain" standard. This is
  the "explain" half, and it belongs in any assessment of the app.
- The residual risk is a shared secret in transit and at rest. TLS on the ZAD
  ingress covers transit; the ZAD Keycloak rotation procedure covers the rest.
- The actual `private_key_jwt` code path does **not** exist in
  `backend/waggle/integrations/oidc.py`. The env var selects a method that is
  currently implemented for one value only, so flipping it is not sufficient on
  its own.
- An issue asking for platform support is filed with the Digi Gilde team; see
  `docs/zad-platform.md`.

## Revisit when

The ZAD Keycloak realm supports `private_key_jwt`. Then: generate a key pair,
register the public key with Keycloak, implement the method in `oidc.py`, and set
`WAGGLE_OIDC_CLIENT_AUTH_METHOD=private_key_jwt`. Supersede this record.
