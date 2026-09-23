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

## 1. `WAGGLE_TRUSTED_PROXY_HOPS` - the router is one hop

The production ingress is **HAProxy** (the OpenShift router), not nginx-ingress.
See `bootstrap/.../odcn-production/ingress-rijksapp.yaml` with
`haproxy.router.openshift.io/*` annotations.

The router **appends** to `X-Forwarded-For`; it does not overwrite it. Under
`forwardedHeaderPolicy: Append`, the OpenShift default, the route backend gets
`option forwardfor`, which HAProxy documents as adding its own header line after
whatever the client sent (`haproxy-config.template` in `openshift/router`;
confirmed by the platform team). A request carrying a forged header therefore
reaches the pod with two `X-Forwarded-For` lines: the client's first, the
router's, holding the real peer, last. `X-Forwarded-Proto` gets the same
treatment.

uvicorn's `--forwarded-allow-ips` can only pick the router's entry when it is
given the router's source range: under `*` it returns the **leftmost** entry, the
one the client wrote. Measured against uvicorn 0.53.0, lines `203.0.113.9` +
`147.181.15.230`:

| `--forwarded-allow-ips` | `request.client.host` |
|---|---|
| `*` (what ZAD had set) | `203.0.113.9` (the forged entry) |
| the router's source range | `147.181.15.230` (the real peer) |
| `127.0.0.1` | the router pod's own address |

The platform team cannot give that range: the router pods sit on the cluster pod
network (the tenant baseline NetworkPolicy selects them by pod label), and their
addresses are not a published, stable set. So Waggle counts hops instead.
uvicorn's proxy handling is off (`--no-proxy-headers`), and
`WAGGLE_TRUSTED_PROXY_HOPS=1` (the image default) makes the app take the
rightmost `X-Forwarded-For` and `X-Forwarded-Proto` entry: the one the router
appended. `WAGGLE_FORWARDED_ALLOW_IPS` is no longer read.

The 2026-09-20 measurement that concluded the router appended nothing read the
header through Starlette's `request.headers.get()`, which returns the first line
only, so it never saw the router's.

What this relies on, and what breaks it:

| Platform change | Effect on Waggle with one hop |
|---|---|
| Policy `Replace` | Harmless: the one entry left is the router's |
| Policy `IfNone` (or route annotation `if-none`) | The client's header survives untouched: the address is forged again |
| Policy `Never` | The client's header passes untouched, so the address is forged again; without one, every request carries the router pod's address |
| A second proxy in front of the router (WAF, load balancer) | The rightmost entry is that proxy's address, shared by everyone; the setting has to go to 2 |
| A pod in an admitted namespace calling us directly | Its own header is taken at face value. Bounded by the tenant baseline NetworkPolicy |

This matters because the rate limiter falls back to the client address on the
cookie-less endpoints and the audit trail hashes it into `ip_hash`.

**Open question** (for the platform backlog, item 1 in the list below): can the
ingress contract state the header policy and the hop count, and announce a
change to either before it happens?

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

1. "Document the X-Forwarded-For contract of the `rig` router" - the header
   policy (`Append`), the number of proxies in front of a tenant pod (one), and
   a notice before either changes. Worth considering for every tenant: the
   `Replace` policy, under which an app that trusts the header gets the real
   peer whatever its proxy setting. Documenting it in the `features/` folder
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
