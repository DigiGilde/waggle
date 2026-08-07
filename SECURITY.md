# Security reports

Found a vulnerability in Waggle? Thank you for taking the time to report it.

> See also the [README disclaimer](README.md#waggle): Waggle is an individual
> experiment and is **not** maintained as production software. There is no
> formal security SLA.

## How to report

Waggle follows the **Coordinated Vulnerability Disclosure (CVD)** process of
the Dutch National Cyber Security Centre (NCSC):

- Read `https://www.ncsc.nl/.well-known/security.txt` for the current contact
  details, PGP key and disclosure policy.
- The Waggle instance itself serves `/.well-known/security.txt` as a redirect
  to that same NCSC source, so scanners and `securitytxt.org` get the same
  point of contact.

Do **not** open a public issue for security findings. Use the NCSC route above,
or send a confidential mail to `robbert.bos@rijksoverheid.nl` with "Waggle
security" in the subject line.

## In scope

- Authentication / session handling (`backend/waggle/auth.py`,
  `backend/waggle/api/middleware.py`)
- Token encryption / HKDF domain separation (`backend/waggle/crypto.py`)
- The Mattermost integration (`backend/waggle/integrations/mattermost.py`,
  `backend/waggle/api/accounts.py`, `backend/waggle/security.py`)
- Markdown/HTML sanitization in the frontend (`frontend/src/lib/markdown.ts`)
- CSP / security headers / CSRF Origin validation

## Out of scope

- Theoretical weaknesses under threat models the project explicitly does not
  cover: multi-user, multi-tenant, public deploys, audit logging, role-based
  access control. See the README disclaimer.
- Issues that are only reproducible with root/admin access to the host machine
  Waggle runs on.
- DoS through brute computational load. Rate limits are a bucket per
  authenticated user (the client IP as fallback for cookie-less endpoints),
  never one global bucket; see "Rate limiting" in `docs/security.md`.

## What to expect

An individually maintained experiment cannot guarantee a 24/7 response. A
realistic triage window is a few working days. For critical findings (RCE, auth
bypass, exfiltration of encrypted-at-rest tokens) I aim to respond within 48
hours.
