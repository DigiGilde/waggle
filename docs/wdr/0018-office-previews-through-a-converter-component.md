# WDR-0018: Office previews through a converter component, not in the browser

- **Status**: Accepted
- **Date**: 2026-10-30

## Context

Word, ODF and PowerPoint attachments are common in the channels Waggle
follows, and until now a click downloaded them. Mattermost itself has no
preview for these files (its web app shows PDF, images, video and code). A
server that has one runs a plugin (Collabora, ONLYOFFICE). Both are full
office suites with a footprint and licence terms out of proportion to one
file in, one PDF out. Ours runs neither.

Two review rounds weighed the alternatives:

- **Rendering in the browser** covers too little. `docx-preview` reads only
  `.docx`. Nothing maintained reads `.odt`, `.doc` or `.ppt`, and ODF is on the
  Forum Standaardisatie pas-toe-of-leg-uit list. SheetJS, the one library that
  reads `.ods`, publishes its fixes only on its own CDN, outside Dependabot,
  while the npm release carries an open prototype-pollution CVE. Any of them
  also runs a parser of untrusted files in the page that holds the session, and
  the CSP and supply-chain cost of that falls on the whole app.
- **Extracting text on the server** loses layout, tables and images, and still
  needs a parser per format in the backend.
- **LibreOffice inside the backend image** puts a parser of untrusted files
  next to the Mattermost tokens, the database credentials and the key.
- **Spreadsheets do not belong on a print-to-PDF path.** A sheet has no pages:
  a PDF cuts it at arbitrary columns, hides what does not fit, and a sparse
  sheet (two cells at opposite corners) makes LibreOffice spend its whole
  timeout and need a restart. The result is a worse view than the download.

## Decision

The backend converts Word, ODF text, RTF and PowerPoint/ODF presentation
attachments (`.docx .odt .doc .rtf .pptx .odp .ppt`) to PDF with LibreOffice,
through a Gotenberg container that runs as a separate ZAD component with no
Waggle secrets (no Mattermost token, database credentials or key). It has only
its own basic-auth credentials. The frontend shows the PDF in the browser's own
PDF viewer, as it does for PDF attachments. Spreadsheets (`.xlsx .xls .ods`)
are not previewed: their cards download, with the spreadsheet icon and the
"Rekenblad" label.

- **The image** is upstream `gotenberg:<version>-libreoffice`, pinned on tag
  and digest, behind a thin `containers/converter/Containerfile` that adds only
  a numeric `USER` (upstream's own user) and the CMD with every hardening flag
  (`security.md` lists them).
  Flags and not env vars: a misspelled env name is silently ignored, an unknown
  flag stops the container. Basic auth is required: the container does not start
  without credentials.
- **A content gate** (`services/office_sniff.py`) runs before the converter,
  because LibreOffice picks its import filter by content, not by name. A
  workbook named `.docx`, HTML, or random bytes would otherwise convert. The
  converter gets the extension the gate detected.
- **Tagged PDFs, no metadata**: the request is the file and
  `nativeTaggedPdf=true`, nothing else. Headings, lists and tables reach a
  screen reader in viewers that read PDF tags. No filename reaches the
  converter.
- **One conversion at a time per backend**, waiting at most 5 s for the slot,
  then `busy`. Failures are RFC 9457 problems typed
  `/problems/document-preview/<code>`, so the frontend shows one Dutch sentence
  per cause.
- **Production only.** The converter runs in the `productie` deployment.
  Staging has none, the feature is off there and cards download. Production
  without both credentials also keeps it off.
- **Its own workflow** (`converter.yaml`): a pull request builds, runs the
  contract test and gates on trivy. A push to beta also publishes the image. A
  manual run on beta deploys only the converter to production. Waggle's deploy
  jobs do not mention it.

Waggle calls Gotenberg's HTTP API directly, with no service of its own in
between. Gotenberg is already a generic conversion API, so moving to a shared
converter later is a change of URL, not of code.

## Consequences

- **Quota**: one component of 1 CPU / 1 GiB limits (50m / 256Mi requested) in
  `productie` only. Measured on Gotenberg 9.16: 8 MiB idle, about 60 MiB after
  a conversion, 232 MiB peak over the contract test, which includes a 20 MB
  upload and a timeout. A campaign of some 330 conversions on Gotenberg 8.39
  peaked at 530 MiB. The image is 0.9 GB. LibreOffice stops after five idle
  minutes, so the first preview after a quiet spell takes about 2 s longer. A
  small document converted in about 0.2 s locally. There is one LibreOffice
  and no replica.
- **The memory limit has to be pinned.** ZAD's nightly tuner lowers a limit
  nobody edited to about 1.5 times the observed peak, and Gotenberg stops
  LibreOffice before it reaches the limit, answering 422. On a lowered limit
  ordinary documents would come back as "too large", with no OOM kill for the
  platform to react to. [deployment.md](../deployment.md#service-converter)
  pins it by editing the limit once after creating the component. Read from
  the platform's source, not observed on the cluster.
- **Patch cadence**: 21 LibreOffice CVEs were announced between May and October
  2026, and Gotenberg fixes security issues in its latest release only. It
  released seven times between 1 and 17 December 2026, and the 8.x line this
  work started on ended without the fix for GHSA-3v3v-7mvv-p8cw. So the pin
  has to follow upstream within days, each time through a Dependabot PR, a merge
  and a manual run of the workflow. The signal is Dependabot on Gotenberg
  releases, not trivy: LibreOffice in this image is a Debian trixie-backports
  package, which trivy matches against advisory data that may not track
  backports.
- **A compromised converter** sees every document converted after it, until the
  pod restarts. `--libreoffice-restart-after=1` bounds LibreOffice's own state
  and resource use to one file. It does not contain code execution, since a
  compromise that has left the `soffice` process persists in the container. No
  Waggle secret and no earlier document is kept there.
- **The hop is plain HTTP.** The backend reaches the converter at
  `http://productie-converter:3000` with basic auth. The component has no route
  from outside and the NetworkPolicy admits only the own deployment plus the
  router and the operations and backup namespaces, but the bytes and the
  credentials are not encrypted on the cluster network. Gotenberg can serve TLS
  (`--api-tls-cert-file`, `--api-tls-key-file`). It needs a certificate the
  backend trusts, which this deployment does not provide. Accepted.
- **Egress is still open at the network level**: ZAD's baseline policy lets
  every pod reach the internet on ports 80 and 443, the other pods of its
  deployment on any port, the PostgreSQL pods in the namespace and the
  platform's shared services. ZAD cannot narrow it per component, so
  Gotenberg's deny flag is the only control on what LibreOffice fetches, and
  a compromised converter can open connections to the backend and to the
  database port, with credentials for neither.
- **Accessibility**: PDF is the viewing format only. It is tagged, with no
  PDF/UA or PDF/A claim. Chrome and Edge ignore PDF tags, so the structure only
  helps in viewers that read it. A PDF page does not reflow, which is a
  limitation against WCAG 1.4.10 for text documents. "Download" is the
  accessible route. This limitation belongs in the accessibility statement,
  which the go-live checklist still lists as missing.
- **Fonts are substituted**: the layout can differ from Word's.
- **The document title** differs by route. Inside the modal the browser's viewer
  shows a random id (the PDF has no title and the URL is a blob), while a tab
  of its own (a phone, or "Nieuw tabblad") shows the file's name.
- **Phones** open the PDF in a tab of their own on a tap, as a PDF attachment
  does, because mobile browsers do not embed it reliably. That tab cannot say
  a file is too large, so a file over 20 MiB downloads there.
- **No cache on the server**. A PDF lives only in the tab's memory. Reopening
  in a new tab converts again.
- **Logs** are pseudonymous, not anonymous, and last as long as the platform
  keeps them. The two preview lines carry outcome, extension, size bucket and
  timings. Like every line they also carry the request context (`request_id`,
  `method`, `path`, `origin`), and `path` holds the file id and, for a tab of
  its own, the file name as `.pdf`. The pod's `request` line logs
  that path with the pseudonymous user id under the same `request_id`. They are
  operational telemetry, not a record of processing, and not a Logboek
  Dataverwerkingen ([privacy.md](../privacy.md)).

## Revisit when

- Real use shows spreadsheets matter: a table view in the page, not a PDF.
- An accessibility review asks for reflow: a reading view built from the tagged
  PDF.
- ZAD offers per-component egress rules, or a document converter as a platform
  service: the egress caveat, or the component, can go.
- The deployment can give the backend a certificate for the converter, or the
  platform encrypts traffic between components: serve Gotenberg over TLS.
- The quota tightens, or the converter is hardly used: remove it (unset the URL,
  delete the component).
