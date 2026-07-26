# Security architectuur

Overzicht van de security-primitieven en design-keuzes in Waggle. Bedoeld
voor reviewers (interne audit, NCSC, externe consultancy) en voor
ontwikkelaars die nieuwe security-relevante code toevoegen. Voor
productie-deploy-stappen en environment-variabelen: zie
[`deployment.md`](deployment.md).

## Threat model

Meerdere gebruikers, één proces, één pod, één gedeeld volume. Gehost op de
Nederlandse overheidscloud (ZAD / `rijksapp.nl`). De primaire schermwaarde:

- Mattermost-tokens voor het persoonlijke account van de gebruiker
- OIDC refresh-tokens voor Keycloak-sessie
- Cookies + sessie-data tijdens login-flow
- Inhoud van bewaarde Mattermost-berichten (privacy)

De primaire aanvalsvectoren:

- Token-exfiltratie via SQL-injection of file-read
- XSS / CSRF tegen de SPA
- Replay-aanvallen op login-tokens
- **Cross-tenant lekken**: de gegevens, tokens of uitgaande berichten van de ene
  gebruiker bereikbaar via de sessie van een andere
- Man-in-the-middle op de transport-laag (ZAD-ingress regelt TLS)
- Compromittering van de ZAD-Keycloak-realm (out-of-scope; aanname:
  ZAD-platform veiliger dan onze app)

### Cross-tenant-isolatie is een primaire eis

Sinds de OIDC-login draaien er meerdere gebruikers in hetzelfde proces. Isolatie is
daarmee geen buiten-scope-item maar een kerneis, en ze rust op twee lagen:

- **Op het requestpad**: elke tenant-tabel heeft een `user_id`-FK en elke query loopt
  via `Depends(require_user)`.
- **Buiten het requestpad**: de uitgaande wachtrij (`scheduled_runner`) draait zonder
  gebruiker en heeft die vangrail niet. Daar is de isolatie een *databasegarantie*.
  `outgoing_posts` heeft composite foreign keys naar `cards(id, user_id)` en
  `connected_accounts(id, user_id)`: een rij kan niet aan de kaart van een ander hangen,
  en het account waarvan het token de rij verstuurt is per constraint een account van de
  eigenaar van die rij. De runner leest zijn afzender van de rij, nooit van de kaart.

Wat **buiten** scope valt: geavanceerde DoS-bescherming (ZAD-ingress regelt
rate-limiting op netwerk-niveau) en gerichte aanvallen op ZAD-infrastructuur.

## Crypto-primitieven

### HKDF-domain-separation

De rauwe `WAGGLE_SECRET_KEY` wordt **nooit** direct gebruikt. Elke
crypto-context derives een eigen key via HKDF-SHA256 met een unieke
domein-string. Vier domeinen:

| Domein | Gebruik |
|---|---|
| `waggle-fernet-v1` | Fernet-key voor Mattermost-token-encryptie at rest |
| `waggle-cookie-v1` | itsdangerous `TimedSerializer`-key voor sessie-cookie |
| `waggle-oidc-refresh-v1` | Fernet-key voor OIDC refresh/access/id-tokens at rest |
| `waggle-oidc-state-v1` | Starlette `SessionMiddleware`-key voor PKCE-state-cookie |

Bron: `backend/waggle/crypto.py`.

**Waarom**: compromittering van één domein-key impliceert geen toegang tot
de andere. Bij toevoegen van een nieuw crypto-domein altijd een **nieuwe
versioned string** (`waggle-<naam>-v1`) gebruiken, nooit een bestaande
hergebruiken.

### HKDF non-zero salt

`_derive_key` gebruikt `salt=b"waggle-2026"` (vast applicatie-niveau,
niet rotation-proof). Voorkomt zero-salt-fallback uit RFC 5869.
Functioneel werkt het ook met `salt=None` mits `WAGGLE_SECRET_KEY` goed
entropie-rijk is, maar non-zero salt is best-practice.

Bron: `backend/waggle/crypto.py:HKDF_SALT`.

### MultiFernet-rotation

`fernet_for_tokens()` en `_fernet_for_oidc()` returnen optioneel een
`MultiFernet([new, legacy])` wanneer `secret_legacy` wordt meegegeven.
Encrypt-pad gebruikt altijd de eerste key (= nieuw), decrypt-pad probeert
beide in volgorde. Tijdens een sleutelrotatie kan zo elke bestaande
ciphertext nog gelezen worden terwijl alle nieuwe writes met de nieuwe
key encrypten.

Operationeel: `WAGGLE_SECRET_KEY_LEGACY` wordt **alleen** gezet tijdens
het rotation-window (~24u). De `waggle rotate-keys`-CLI re-encrypt alle
DB-rows in batch; daarna kan `WAGGLE_SECRET_KEY_LEGACY` weg.

Bron: `backend/waggle/crypto.py:fernet_for_tokens` +
`backend/waggle/admin_cli.py:rotate_keys`.

Cookie-signing volgt hetzelfde pattern via itsdangerous's
list-of-keys-API in `backend/waggle/auth.py:_serializer`.

### Fernet TTL op OIDC-refresh-tokens

`decrypt_oidc_token` accepteert `ttl_seconds`-parameter. Refresh-tokens
decrypten alleen als de Fernet-timestamp binnen `oidc_session.expires_at
+ 7 dagen` ligt. Beperkt de window voor stolen-token-replay als een
backup of DB-dump van een verre datum opduikt.

Bron: `backend/waggle/services/auth_service.py:_refresh_token_ttl`.

## OIDC-validatie (NL GOV profile)

`backend/waggle/integrations/oidc.py:validate_id_token` voert per
id-token de volgende checks uit:

1. **Signature**: tegen Keycloak's JWKS (60-min cache, stale-fallback bij
   network-error op JWKS-fetch).
2. **`iss`**: exact match met `WAGGLE_OIDC_ISSUER`.
3. **`aud` / `azp`**: client-id moet in `aud`-list of als `azp`.
4. **`exp`**: authlib-built-in (claim.validate()).
5. **`iat`**: max 5 min in de toekomst (clock-skew-tolerance).
6. **`jti`-replay**: in-memory `TTLCache` (default 10000 entries / 600s)
   houdt eerder geziene `jti`-waarden bij. Hergebruik = reject.
   Configureerbaar via `WAGGLE_OIDC_JTI_CACHE_MAXSIZE` +
   `_TTL_SECONDS`.
7. **`acr`** (optioneel): wanneer `WAGGLE_OIDC_REQUIRED_ACR` gezet is,
   moet `claims["acr"]` exact matchen. Tegelijk wordt het niveau
   aangevraagd in de authorization-request (`acr_values=`).
8. **`nonce`** (optioneel): wanneer de caller een `expected_nonce`
   meegeeft, moet `claims["nonce"]` matchen. Voor refresh-flow waar geen
   nonce is, wordt deze check overgeslagen.

Login-init genereert per request een verse nonce via
`secrets.token_urlsafe(32)`, slaat het op in de PKCE-state-cookie en
stuurt het mee in `authorize_redirect()`. Bij callback wordt de
opgeslagen nonce vergeleken met de `nonce`-claim in het id-token.

Bron: `backend/waggle/api/auth.py:login` + `callback`.

## Transport + middleware

### Origin-validatie (CSRF)

Alle muterende verbs (POST/PUT/PATCH/DELETE) checken `Origin` tegen
`WAGGLE_ALLOWED_ORIGINS`. Mismatched origin = 403. Servicepaden
(backchannel-logout, etc.) zijn in `CSRF_EXEMPT_PATHS` uitgesloten.

Bron: `backend/waggle/api/middleware.py:make_origin_middleware`.

### Sec-Fetch-Site (CSRF defense-in-depth)

Voor moderne browsers wordt de `Sec-Fetch-Site` request-header
gecheckt: `cross-site` op een muterend verb → 403. Niet-spoofable
vanuit JavaScript, dus betrouwbaarder dan Origin alleen. Missing header
(oudere clients) valt door naar de Origin-check.

Bron: `backend/waggle/api/middleware.py` (zelfde middleware-functie).

### Rate-limiting (per gebruiker, IP als fallback)

`slowapi` met een eigen `key_func`: bij een geldige sessiecookie (alleen een
HMAC-check, geen database-hit) is de bucket de ingelogde gebruiker; zonder
geldige cookie valt hij terug op het client-IP. Dit is eerlijker in een
multi-tenant opstelling - één gebruiker achter een gedeelde NAT vult niet de
bucket van iedereen - en het blijft een bucket per gebruiker, nooit één globale
sleutel. Endpoints zonder cookie (`/api/auth/login`, backchannel-logout) blijven
per-IP.

- `/api/auth/login`: 20/hour (per-IP, geen cookie)
- `/api/me` DELETE: 3/hour
- Export: 5/hour
- Import: 10/hour
- Nieuw bericht plannen (`POST /api/scheduled-posts`): 30/hour
- Direct verzenden (`POST /api/messages`): 30/minute
- Kanaal-/personenkiezer (`GET /api/mm/targets` / `/api/mm/people`): 60 resp.
  20/minute

De IP-fallback vereist `--forwarded-allow-ips` op uvicorn zodat het echte
client-IP uit `X-Forwarded-For` (gezet door ZAD-ingress) wordt gebruikt - anders
zou elke IP-gekeyde request hetzelfde proxy-pod-IP zien en zouden die clients één
rate-limit-bucket delen.

Configureerbaar via `WAGGLE_FORWARDED_ALLOW_IPS` env-var.

### Logging PII-redactie

Alle logging loopt door één pijplijn: structlog rendert via een
`ProcessorFormatter` op de root-handler, en dezelfde keten verwerkt ook
stdlib-`logging`-records en de uvicorn-loggers (die expliciet naar root
propageren i.p.v. hun eigen handlers te gebruiken). De redactie draait op
precies één punt in die keten en scrubt bekende secret-vormen, ook in
geciteerde/JSON-vorm, in geneste veldwaarden en in traceback-tekst:

- `Authorization: Bearer <x>` en `"Authorization": "Bearer <x>"`
- `Cookie:`/`Set-Cookie:`-waarden (alle pairs, niet alleen het eerste)
- `token=x`, `"token": "x"`, `access_token`, `MMAUTHTOKEN`, ...
- OAuth-queryparameters (`?code=`, `&state=`) in URLs en access-logregels
- event-velden met een secret-naam (`token`, `password`, `authorization`)
  worden integraal vervangen door `REDACTED`

De redactie is een best-effort vangnet op bekende patronen. De primaire
verdediging blijft source-side sanitization: log `str(exc)` of een
allowlist-samenvatting (`_sanitize_error`), nooit rauwe payloads of headers.

Logniveau instelbaar via `WAGGLE_LOG_LEVEL` (default `INFO`). Elke request
krijgt via middleware een `request_id` dat in alle logregels van die request
meekomt.

Bron: `backend/waggle/logging_config.py`.

## Sessie-cookies

`SessionMiddleware` (Starlette) voor PKCE-state tijdens OIDC-redirect:

- 10 minuten TTL
- `HttpOnly`, `SameSite=Lax`
- `Secure` flag automatisch in productie (`WAGGLE_ENVIRONMENT=production`)
- Signed met `oidc_state_signing_key(secret)` - eigen HKDF-domein

Post-auth-sessie (`waggle_session`):

- 30 dagen TTL (configureerbaar via `WAGGLE_COOKIE_MAX_AGE`)
- `HttpOnly`, `SameSite=Lax`, `Secure` in prod
- itsdangerous `TimedSerializer` met `cookie_signing_key(secret)`

## Frontend-side CSP

Nginx serveert de SPA met strict CSP (geen `'unsafe-inline'`):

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
media-src 'none';
worker-src 'self';
base-uri 'self';
form-action 'self';
upgrade-insecure-requests
```

`connect-src` en `form-action` zijn `'self'`-only: de SPA praat uitsluitend
met de eigen same-origin backend. De redirect naar Keycloak is een top-level
navigatie (valt onder geen van beide directives), dus de Keycloak-origin
hoeft hier niet op de whitelist. De config is statisch (geen
`${OIDC_ISSUER}`-substitutie meer).

`frame-src 'self'` staat de HTML-bijlage-preview toe: die laadt het
same-origin endpoint `/api/mm/file/...?preview=html` in een afgeschermde
iframe. Dat antwoord is zelf dichtgetimmerd (backend-CSP `sandbox
allow-scripts`, opaque origin, geen netwerk), dus same-origin frames
toestaan blijft veilig terwijl `frame-ancestors 'none'` nog steeds verbiedt
dat iemand de SPA zelf inbedt.

Plus zeven andere security-headers: HSTS met preload-token, X-Frame,
X-Content-Type, Referrer-Policy, Permissions-Policy, COOP, CORP. Zie
`containers/frontend/default.conf`.

## Sleutelrotatie

Stap-voor-stap-procedure: zie `docs/deployment.md` sectie
"Sleutelrotatie".

## Coordinated Vulnerability Disclosure

`/.well-known/security.txt` redirect naar
`https://www.ncsc.nl/.well-known/security.txt` (NCSC voert het
CVD-proces uit voor Rijksoverheid). Configuratie in
`containers/frontend/default.conf` (nginx) +
`backend/waggle/main.py` (FastAPI-route, fallback voor lokale dev). Zie
`SECURITY.md` voor disclosure-policy.

## Security-scanning in CI

`.forgejo/workflows/security-scan.yaml` draait op elke push + PR +
weekly cron:

- `pip-audit`: Python SCA via OSV
- `bandit`: Python SAST
- `npm audit`: JS SCA
- `trivy fs`: filesystem CVE-scan
- `syft`: SBOM-generatie (SPDX + CycloneDX als artifact)

Plus `trivy image` in de `_container-build`-workflow op de gebouwde
images, vóór de push naar de registry.

Tool-versies zijn gepind met `# renovate:`-markers; Renovate raised
weekly PRs voor versie-bumps.

## Geparkeerde bijlagen

Bijlagen van concepten, geplande berichten en antwoorden staan tot het moment
van verzenden op schijf onder `<data_dir>/outgoing-files/`; Waggle uploadt ze
pas bij het verzenden zelf. De inhoud is at rest versleuteld met Fernet onder
een eigen HKDF-domein (`waggle-parkedfile-v1`), dus een volume-snapshot of
backup geeft de inhoud niet prijs. Per gebruiker geldt een plafond
(`WAGGLE_MAX_PARKED_BYTES_PER_USER`, default 1 GB).

Bron: `backend/waggle/services/outgoing_files.py`.

### Orphan-sweep (7 dagen)

Een bijlage die in de composer wordt losgekoppeld (chip verwijderd, tabblad
gesloten voordat het concept was opgeslagen) hangt aan geen enkele rij meer.
Een dagelijkse loop verwijdert zulke losse mappen zodra ze ouder zijn dan 7
dagen. Alles waar nog een concept, gepland bericht of verzonden bericht naar
verwijst blijft staan - de verwijzingen worden over alle gebruikers heen
verzameld.

Bron: `backend/waggle/services/cleanup_runner.py:run_orphan_file_sweep_once`.

## Bewaartermijnen (dataminimalisatie)

Twee kolommen op `settings` bepalen wat er automatisch verdwijnt:
`retention_finished_posts_days` en `retention_completed_cards_days`. Beide
staan op 30, 90, 180, 365 of leeg; leeg betekent: die categorie wordt niet
opgeruimd. De termijn is dus een **gebruikersinstelling**, geen env-var.

- Nieuwe accounts staan standaard op 90 dagen.
- Accounts van vóór de migratie staan **uit**. Dat is een bewuste keuze: de
  eerste nachtelijke opruiming zou anders jaren archief hebben gewist voordat
  iemand de instelling had gezien. Die gebruikers krijgen eenmalig een bericht
  met het aanbod om alsnog op 90 dagen te zetten.

De dagelijkse `retention_sweep` verwijdert per gebruiker:

- afgehandelde uitgaande berichten (verzonden, geannuleerd, mislukt) inclusief
  hun bijlagen;
- voltooide en gelezen kaarten, maar alleen die zonder notitie en zonder nog
  levend uitgaand bericht (een concept aan die kaart zou anders mee cascaden).

Wat op **geen enkele leeftijd** verdwijnt: concepten, en kaarten met een
notitie. Dat is onafgemaakt of zelf toegevoegd werk. Een kaart die Mattermost
nog een unsave schuldig is (`cleanup_status` pending, running of failed) wordt
evenmin opgeruimd, zodat die verplichting niet stil wegvalt.

De sweep draait ook met `WAGGLE_DRY_RUN=1`: privacy-gedreven verwijdering is
een verplichting, geen schrijfactie naar Mattermost - dezelfde regel als bij
`audit_purge`. De loop verschijnt als `retention_sweep` in `/api/health`.

Bron: `backend/waggle/services/retention_service.py` +
`backend/waggle/services/cleanup_runner.py:run_retention_sweep_once`.

## Audit-trail

`audit_events` SQL-tabel logt:

- Login, logout, account-verwijdering en acceptatie van de voorwaarden
  (`account_login`, `account_logout`, `account_deleted`, `terms_accepted`)
- Koppelen en loskoppelen van een Mattermost-token (`mm_token_connected`,
  `mm_token_removed`) - alleen metadata, nooit het token zelf
- Export en import van de eigen data (`data_export`, `data_import_replace`,
  `data_import_merge`)
- Bijlagen die naar Mattermost vertrekken (`outgoing_attachment_sent`) en
  uploads die op het quotum stuiten (`outgoing_attachment_quota`)
- Automatisch opgeruimde rijen (`retention_purged`) - alleen de aantallen per
  categorie, geen inhoud

Bron: `backend/waggle/models/audit_event.py:VALID_EVENT_TYPES`.

Retentie: 90 dagen (configureerbaar via `WAGGLE_AUDIT_RETENTION_DAYS`).
Nightly `audit_purge`-background-loop verwijdert oudere rijen.

## Verdere referenties

- `docs/deployment.md` - operationele go-live-checklist
- `SECURITY.md` - CVD-policy
- `CONTRIBUTING.md` - secure-coding-conventies
- `.forgejo/workflows/security-scan.yaml` - CI-scans
- `backend/waggle/crypto.py` - alle crypto-primitieven
- `backend/waggle/integrations/oidc.py` - OIDC-validatie
- `containers/frontend/default.conf` - frontend CSP + headers
