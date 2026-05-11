# Beveiligingsmeldingen

Heb je een kwetsbaarheid in Waggle ontdekt? Bedankt dat je de tijd neemt om
hem te melden.

> Zie ook de [README-disclaimer](README.md#waggle): Waggle is een individueel
> experiment en wordt **niet** als productie-software beheerd. Er is geen
> formele beveiligings-SLA.

## Hoe melden

Waggle volgt het **Coordinated Vulnerability Disclosure (CVD)**-proces van
het Nationaal Cyber Security Centrum (NCSC):

- Lees `https://www.ncsc.nl/.well-known/security.txt` voor de actuele
  contactgegevens, PGP-sleutel en disclosure-policy.
- De Waggle-instantie zelf serveert `/.well-known/security.txt` als redirect
  naar dezelfde NCSC-bron, zodat scanners en `securitytxt.org` hetzelfde
  contactpunt krijgen.

Open **geen** publieke issue voor security-bevindingen. Gebruik de
NCSC-route hierboven, of stuur een vertrouwelijke mail naar
`robbert.bos@rijksoverheid.nl` met "Waggle security" in het onderwerp.

## Wat in scope valt

- Authenticatie / sessie-handling (`backend/waggle/auth.py`,
  `backend/waggle/api/middleware.py`)
- Token-encryptie / HKDF-domain-separation (`backend/waggle/crypto.py`)
- Mattermost-koppeling (`backend/waggle/integrations/mattermost.py`,
  `backend/waggle/api/accounts.py`, `backend/waggle/security.py`)
- Markdown-/HTML-sanitization in de frontend (`frontend/src/lib/markdown.ts`)
- CSP / security-headers / CSRF-Origin-validatie

## Niet in scope

- Theoretische zwaktes onder dreigingsmodellen die het project expliciet niet
  dekt: multi-user, multi-tenant, openbare deploys, audit-logging,
  rolgebaseerde toegang. Zie de README-disclaimer.
- Issues die alleen reproduceerbaar zijn met root-/admin-toegang tot de
  hostmachine waarop Waggle draait.
- DoS via brute computational load (rate-limits zijn per-IP, niet globaal).

## Wat je kan verwachten

Een individueel onderhouden experiment kan geen 24/7-response garanderen.
Realistische triage-termijn is enkele werkdagen. Voor kritieke bevindingen
(RCE, auth-bypass, exfiltratie van encrypted-at-rest tokens) probeer ik
binnen 48 uur te reageren.
