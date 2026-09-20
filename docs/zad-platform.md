# ZAD platform notes

What we established about the ZAD platform (`zad.rijksapp.nl`) while preparing
the deployment, and the questions still open with the Digi Gilde team.

This is a research log, not instructions. For the deploy itself see
[`deployment.md`](deployment.md); for the choices that came out of this research
see the [decision records](wdr/README.md).

Most answers come from [RijksICTGilde/RIG-Cluster](https://github.com/RijksICTGilde/RIG-Cluster),
the public source of truth for ZAD's Operations Manager. Everything here is a
point-in-time finding: verify before go-live rather than trusting the date on
this file.

## 1. `WAGGLE_FORWARDED_ALLOW_IPS` - ingress CIDR

The production ingress is **HAProxy** (the OpenShift router), not nginx-ingress.
See `bootstrap/.../odcn-production/ingress-rijksapp.yaml` with
`haproxy.router.openshift.io/*` annotations. HAProxy sets `X-Forwarded-For`
correctly by default: it overwrites an incoming value with the real client IP.

**Pragmatic default**: `WAGGLE_FORWARDED_ALLOW_IPS=*` is acceptable as long as
the ZAD NetworkPolicy guarantees that only HAProxy router pods can reach the
backend (no direct pod-IP access from other namespaces).

This matters because the rate limiter falls back to the client IP for cookie-less
endpoints. Trust the wrong hop and every such request shares one bucket.

**Open question:**
> Which CIDR range do your HAProxy router pods have on odcn-production? And does
> your NetworkPolicy guarantee that `waggle-backend` is only reachable through
> that HAProxy (no east-west traffic from other namespaces straight to our
> pods)?

## 2. `WAGGLE_OIDC_REQUIRED_ACR` - eIDAS Level of Assurance

No mention of ACR/eIDAS LoA in the ZAD docs or templates
(`features/keycloak-*.md`, `docs/keycloak.md`). ZAD configures no `acr_values`
mapping in the standard SSO-Rijk IDP setup.

**Pragmatic default**: `WAGGLE_OIDC_REQUIRED_ACR=` (empty), check disabled. The
NL GOV profile makes acr validation a SHOULD, not a MUST, as long as no
realm-specific LoA is issued.

**Open question:**
> Does your SSO-Rijk IDP include an `acr` claim in id tokens for rijksapp
> projects? If so, which value (an eIDAS LoA URL or a realm-specific ACR name)?
> We would like to set `WAGGLE_OIDC_REQUIRED_ACR` if needed so that we reject
> tokens with a lower level.

## 3. Client authentication

ZAD uses **`client_secret`**-based authentication. See
`features/keycloak-additional-clients.md`: the Kubernetes secret contains
`client-id` + `client-secret` + `realm` + `host` + `discovery-url`. No
`private_key_jwt` setup in the templates or bootstrap.

This is the finding behind [WDR-0001](wdr/0001-oauth-client-authentication.md),
which records the deviation from the NL GOV OAuth profile and the migration path.

**Open question (long term):**
> Is there a roadmap item to support `private_key_jwt` (RFC 7521 + RFC 7523) as a
> client authentication method on the Keycloak token endpoint? The NL GOV
> Assurance Profile for OAuth 2.0, section 3.3, makes this mandatory (`MUST`). We
> would like to migrate as soon as it is available for our realm.

## 4. Redirect URIs and wildcards

ZAD uses **wildcards** in Keycloak redirect URIs (for example
`https://grist.rijksapp.nl/*`, see `features/keycloak-additional-clients.md`).
Our requirement of an exact match for the post-logout redirect URI is stricter
than ZAD's usual practice.

Waggle allows only two post-logout redirect URIs (`/account-verwijderd` and
`/inloggen`). Confirm the realm config supports that; otherwise the Keycloak
client needs a manual realm config rather than the `additional-clients` template.

**Open question:**
> Can your Keycloak realm set the two URIs as an **exact match** on `Valid post
> logout redirect URIs` (instead of a wildcard `https://waggle.rijksapp.nl/*`)?
> The reason is open-redirect mitigation. If wildcards are the standard for your
> SSO template we will accept that as a justified deviation, but exact match is
> our preference.

## 5. Security headers + HSTS - a double set

`features/security-headers.md` shows that ZAD already applies security headers
itself, through:

- the HAProxy router annotation
  `haproxy.router.openshift.io/hsts_header: "max-age=31536000;includeSubDomains;preload"`
- `opi/middleware/security_headers.py` as FastAPI middleware on Operations
  Manager apps

Our nginx container sets these headers too (8 of them, with a stricter CSP).
**That is fine**: the browser honours the strictest value, and a double HSTS set
is harmless. Two CSP headers do not compete: each policy is enforced on its own
and a request is blocked as soon as any one of them blocks it, so what applies
is the intersection. Order is irrelevant and ours does not take precedence, so
a directive the platform narrows stays narrow however wide we set it. A blocked
resource therefore has to be checked against both policies, not only against
`containers/frontend/default.conf`.

No question for the Digi Gilde team; our headers work alongside theirs.

## 6. Path-based ingress

`features/multi-path-ingress.md` shows the Operations Manager UI supports
multiple paths per ingress, which is what Waggle uses. The reasoning is recorded
in [WDR-0002](wdr/0002-path-based-ingress.md).

## 7. Image publishing

The Operations Manager UI pulls images from any OCI registry as long as it is
publicly reachable; there is no Logius-own-registry requirement.

Waggle publishes to
`code.overheid.nl/robbert.bos/waggle/waggle-{backend,frontend}` through the
Logius Forgejo. That works provided the package is public - otherwise the
Operations Manager UI needs an `imagePullSecret`. Verifying that visibility is a
line on the go-live checklist in `deployment.md`.

## Issues to file with the Digi Gilde team

Optimisations, not go-live blockers. File on
[RijksICTGilde/RIG-Cluster](https://github.com/RijksICTGilde/RIG-Cluster/issues).
The bodies are the open questions above; the titles we proposed:

1. "Document the HAProxy router IP range for `--forwarded-allow-ips` config" -
   plus the NetworkPolicy guarantee. Documenting it in the `features/` folder
   would help more apps than ours.
2. "Optional `acr_values` mapping in the SSO-Rijk IDP for LoA validation" - can
   the IDP config add an `acr` mapper that maps the SSO-Rijk authentication level
   through to the eIDAS LoA format?
3. "Optional `private_key_jwt` client auth method for NL GOV OAuth profile
   conformance" - concretely, a `client-auth-method: private_key_jwt` option in
   the `keycloak-additional-clients` config, with key-pair generation and public
   key registration.
4. "Optional exact-match `Valid post logout redirect URIs` (no wildcards)" - an
   `exact-post-logout-uris` flag that writes our two URIs into the client's
   `post.logout.redirect.uris` one-to-one, without the `/*` suffix.
