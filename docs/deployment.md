# Deployment - ZAD (zad.rijksapp.nl)

How Waggle is deployed on ZAD through the Operations Manager UI. ZAD provides
ingress, TLS, Postgres and Keycloak; we provide two container images and the
configuration.

This is the runbook. What we found out about the platform, and the questions
still open with the Digi Gilde team, are in
[`zad-platform.md`](zad-platform.md); the choices that came out of it are in the
[decision records](wdr/README.md).

## Requirements

- Both images published in a registry ZAD can reach. Production pulls the
  **version-tag image** (see "Release and versioning" below) from `ghcr.io`:
  - `ghcr.io/digigilde/waggle-backend:<version>`
  - `ghcr.io/digigilde/waggle-frontend:<version>`

  ZAD pulls without credentials, so both packages have to be public. Releases
  up to `v2026.12.22` are at `ghcr.io/robbertbos`, and those images have to
  stay public while production runs one of them.
- Postgres service and Keycloak realm configured through the Operations Manager
  UI (self-service; ZAD offers both as platform services within the
  deployment).

## Release and versioning

### Version scheme

CalVer `YYYY.M.D`, PEP 440 compatible, derived by hatch-vcs from the git tag.
Tag format: `vYYYY.M.D` (the `v` prefix is stripped). The version sits in the
image metadata (`importlib.metadata.version("waggle")`, also visible in
`/api/openapi.json`).

### API reference

The reference is at `/api/docs`, the document itself at `/api/openapi.json`.
Both under `/api`, because that is the only path the ingress sends to the
backend (WDR-0002). The page loads its script from `/redoc.standalone.js`,
shipped by the frontend container: without a frontend component (a backend
running on its own, without `WAGGLE_STATIC_DIR`) the page stays blank. There is
no Swagger UI.

### CI workflows (`.github/workflows/`)

The container build lives in a reusable workflow `_container-build.yaml`
(`workflow_call`, input `push`), called by four consumers, each with a single
purpose. The `release-tag` workflow builds nothing: it tags a merged release
PR, and the tag runs `release-and-deploy`.

| Workflow             | Trigger          | Does                              | Image tags             |
| -------------------- | ---------------- | --------------------------------- | ---------------------- |
| `test-build`         | pull request     | build + trivy gate, **no push**   | -                      |
| `preview`            | pull request with the label `preview` | build + push, deploy a preview | `:pr-<n>` + `:pr-<n>-<sha>` in `waggle-preview-*` |
| `publish-and-stage`  | push to `beta`, not a release | build + push, CI, deploy staging | `:latest` + `:<sha>` |
| `release-tag`        | push to `beta`   | tag a merged release PR           | -                      |
| `converter`          | change to `containers/converter/`, or by hand | build + contract test, push on `beta`, deploy by hand | `:latest` + `:<sha>` + `:production` |
| `release-and-deploy` | CalVer tag `vX`  | build + push, release, deploy     | `:<version>` + `:<sha>` |

The `:<sha>` tag is set on every push (immutable, traceable). The version is
injected into the image through the build arg `WAGGLE_VERSION` ->
`SETUPTOOLS_SCM_PRETEND_VERSION` (the build context has no `.git`), so the
version is tied to exactly that commit/tag. **Production** deploys happen only
in `release-and-deploy`, on a tag. Every other push to `beta` deploys to the
staging deployment; a merged release PR does not, because its tag builds that
commit and a second build would push a differently versioned image under the
same `:<sha>`. A pull request deploys only as a preview, and only with the
label `preview` (see [Previews](#previews-the-preview-workflow)).

### Releasing

An ordinary merge is not a release. A PR that changes the product says so in
a fragment in `changelog.d/` (see [changelog.d/README.md](../changelog.d/README.md)),
and a change users should hear about adds an in-app note there too (kind
`note`). Both pile up on `beta`, which goes to staging, until a maintainer
releases them:

1. **Prepare**, on a clean `beta` that matches `origin/beta`:

   ```sh
   just release-prepare          # today's tag, or: just release-prepare v2026.10.23
   ```

   Both `release-prepare` and `release-tag` go through `origin`, and refuse
   unless it points at the repository `CHANGELOG.md` links to
   (`release-remote.sh`). In a checkout where that remote has another name, set
   `RELEASE_REMOTE=<name>`.

   `scripts/release/release-prepare.sh` turns the changelog fragments into a
   `## [<tag>]` section above the newest version in `CHANGELOG.md`, one
   heading per kind (`changelog-render.sh`), adds the `[<tag>]` reference
   link and moves the `[unreleased]` comparison (`compare/<tag>...beta`, what
   is on `beta` since this release) on to the new tag. It joins the in-app
   notes into
   `frontend/src/content/releases/<version>.md` (the "Waggle is bijgewerkt"
   banner), deletes all fragments, commits the lot as "Release <tag>" on
   branch `release/<tag>`, and lists the additions that have no in-app note.
   It then pushes the branch and opens the release PR with
   [`gh`](https://cli.github.com), which needs a login for github.com
   (`gh auth login`); without `gh` it refuses before it writes anything.
   `just changelog-draft` shows the same text beforehand without writing
   anything.

2. **Review and edit the release PR.** The section and `<version>.md` are
   ordinary files on the branch: reword, reorder or merge bullets and notes,
   and push more commits to `release/<tag>` until it reads right.

3. **Merge it. That is the release.** On every push to `beta`,
   `release-tag.yaml` runs `scripts/release/release-decide.sh`. When the
   newest `## [<tag>]` section has no tag yet and is newer than every tag, it
   finds the **release commit**: walking back along `beta` (first parent), the
   newest commit that still has that section on top and carries no fragments.
   That is the merged release PR, edits made in it included, whether it landed
   as a squash or with a merge commit. The workflow tags that commit, pushes
   the tag and starts `release-and-deploy` on it. Otherwise the route is `none`.

   Because it looks for the release commit rather than at the pushed one, a
   tagging that failed is repaired by the next push, and a PR merged in
   between is neither tagged nor blocks anything: its fragments wait for the
   next release. The decision fails only when no commit qualifies: the release
   PR itself carried fragments, or a fragment reached `beta` before a release
   PR landed on top of it. Prepare the release again then.
   An in-app note is never required; this is only about the changelog text
   matching what ships.

   `publish-and-stage` uses the same decision and skips only the push that is
   itself the release commit; a failed decision stages as an ordinary push.

The tag runs `release-and-deploy.yaml`. First `guard` decides whether the tag
is a release at all: CalVer format, the newest tag, its commit on `beta`, a
non-empty `## [<tag>]` section, no fragments left. Only then do `build`
(`:VERSION` + `:sha`), `release` (the GitHub release from that section) and
`ci` run, so a tag that fails pushes no image and creates no release. `deploy`
to `productie` follows once all three pass, checking again that no newer tag
landed in the meantime. The release is final from the
tag on: `changelog-frozen.sh` fails CI on any later edit to a tagged section.

**By hand, as a fallback**: when the `release-tag` workflow could not push
the tag, `just release-tag` on `beta` matching
`origin/beta` does the same with your own push: the same decision, the same
release commit, an annotated tag (signed when `tag.gpgSign` is set). When the tag is there but
`release-and-deploy` did not start, start it with
`gh workflow run release-and-deploy.yaml --ref <tag>`.

CI checks every PR with `scripts/release/changelog-check.sh`: a fragment with
an unknown name or kind fails, and so does an entry or heading written
straight into `CHANGELOG.md` above the newest version, which no release would
ever pick up, and so does a stale `[unreleased]` comparison. Because merging an
untagged version section releases it, a PR may only add one from the branch
`release/<tag>` that `release-prepare` creates; any other branch fails.

#### A release with a "Note when rolling out"

A `rollout` fragment becomes a "Note when rolling out" section at the top of
the release: a migration that is not rolling-safe, a check query to run
against production first. Do the work it describes before merging the release
PR.

#### What it needs

- No secret. `release-tag` pushes the tag with the workflow's own token
  (`contents: write`). A tag pushed that way starts no workflow, so it then
  starts `release-and-deploy` through `workflow_dispatch` (`actions: write`),
  which is exempt from that rule.
- A ruleset that restricts who may create `v*` tags has to let GitHub Actions
  through.

### Multiple builds in one day

CalVer has day resolution, so a second release on the same day gets an
incrementing extra segment (PEP 440 conformant, still sorts correctly):
`v2026.5.16`, `v2026.5.16.1`, `v2026.5.16.2`. `next-calver-tag.sh` picks the
first free one. Every same-day tag has its own changelog header that matches
exactly: `## [v2026.5.16.1]`.

### Before the first tag

As long as no `vYYYY.M.D` tag exists, a beta build produces
`0.0.0.dev0+g<sha>` (hatch-vcs has no tag to count from). That is expected;
after the first tag it becomes tidy. The `:<sha>` tag always works.

### Release notes and the GitHub release

Pushing a CalVer tag automatically creates a GitHub release with
`gh release create` (the `release` job, after `guard` and alongside `build`).
The notes come from the changelog section whose header is exactly `## [<tag>]`
(for example `## [v2026.5.12]`). `guard` **fails if that section is missing or
empty**, so no empty releases come into being, and nothing is built or
deployed for such a tag either.

- Helper scripts: `scripts/release/validate-calver-tag.sh` (tag format) and
  `changelog-section.sh` (extraction + empty-notes guard rail), tested in CI
  through `scripts/release/test-release-scripts.sh` (job `release-scripts`).
- **Re-running a failed release**: *re-run* the `release-and-deploy` run for
  that tag (there is no separate manual release workflow any more).
- Token: the automatic run token (`github.token`) with
  `permissions: contents: write`.

### ZAD auto-deploy (the `deploy` job)

Deploying to **production** happens only on a CalVer tag. A PR runs
`test-build` and deploys only as a labelled preview; a push to `beta` deploys to the staging
deployment (see below). You test locally with `just preview`. The `deploy`
job has `needs: [build, release, ci]`, so it only starts after a successful
build, GitHub release and CI run. It then repeats the forward-only check and
puts backend + frontend on the `productie` deployment in one atomic
`zad-actions/deploy@v4` call, gated on the `ZAD_API_KEY` secret (a no-op where
ZAD is not configured). The document converter is not part of it: it has its
own workflow (see "Service: `converter`").

#### The staging deployment (the `deploy-staging` job)

Every push to `beta` that is not a release puts that build on a second,
long-lived ZAD deployment, so a change can be looked at on the platform before
a release makes it production.

- It waits for the images **and the full CI suite** (`needs: [decide, build,
  ci]`), so a build that fails a test never reaches staging. The two run side
  by side. This is also the only CI run of a push to `beta`; a merged release PR
  gets its run on the tag.
- It deploys the **`:<sha>`** image, not `:latest`. The ref then differs on
  every push and ZAD always sees a changed component; a fixed `:latest` ref can
  be treated as a no-op, leaving staging on the previous build while the job
  reports success.
- It is **one** deployment with a fixed URL, always on the latest `beta`. To
  look at one pull request, use a [preview](#previews-the-preview-workflow).
- Enable it by setting the variable `ZAD_STAGING_DEPLOYMENT_NAME` to the
  deployment name. Unset, the job is a no-op, so nothing is deployed until that
  deployment actually exists.
- **It needs the same hostname layout as production** (WDR-0002): both
  components on one hostname. That lives in the deployment-layer
  `publish-on-web` config, which production got by hand at go-live
  (`domain-format: subdomain`, plus `subdomain`, `base-domain` and `issuer`).
  The deploy job cannot set it and never touches it, so a fresh deployment
  falls back to one subdomain per component, and the SPA's `/api/*` calls get
  the frontend's `index.html` with HTTP 200. Set it once:
  `zad service config set publish-on-web --target deployment --deployment <name> --set domain-format=subdomain --set subdomain=<sub> --set base-domain=<domain> --set issuer=letsencrypt`.
  The write replaces the whole document, so send every field.
- **Component definitions are project-wide**, attachments are per deployment:
  a deployment runs the components attached to it, each with its own image.
  `backend` and `frontend` are attached to every deployment, previews included,
  so `zadctl component update` changes production too. A per-deployment value
  goes through `zadctl env add -c <component> --deployment <name> KEY=VALUE`
  (`env set` only changes a key that layer already holds).
- **`WAGGLE_PUBLIC_HOST` needs no setting**: it is an alias to the platform's
  `$PUBLIC_HOST` (as is `WAGGLE_ALLOWED_ORIGINS`) and follows the deployment's
  hostname. `zad alias list -c backend` shows it; `zad env list` does not.
- **Use its own base domain**, `rijksapp.dev`, not the production
  `rijksapp.nl`. A domain new to the project needs an approval, and until then
  the deployment stays on the cluster address with the per-component layout.
- Do not use `clone-from`: it copies the whole database and the volume of the
  source deployment, not only its settings.
- It is **not** production-grade: staging runs whatever last landed on
  `beta`, including migrations. Give it its own Postgres, never the production
  one.

#### Previews (the `preview` workflow)

Put the label **`preview`** on a pull request and it gets a ZAD deployment of
its own, `pr-<number>`. The address appears in a comment on the PR. Every push
updates it; removing the label or closing the PR removes the deployment, the
comment and the images. Without the label nothing runs. Pull requests from
forks and bots never get one. GitHub refuses to delete the last version of a
package, so the cleanup of the only preview leaves one image per package behind,
with a warning.

A preview does not wait for the tests: it deploys as soon as both images are
built and scanned, also when `ci` is still running or red.

What a preview is:

- **Empty.** The workflow does not pass `clone-from`, so ZAD creates a new
  database and a new volume. Data stays there between pushes; after the preview
  is removed ZAD keeps it for another 7 days.
- **Real login.** ZAD gives every deployment its own Keycloak client in the
  project's realm, with that deployment's address as redirect URI and
  `post.logout.redirect.uris` set to the same list. Nothing to configure per
  PR. The back-channel logout URL is not set, so a sign-out from the Keycloak
  console only reaches a preview at the next session re-check.
- **Writes to Mattermost for real.** Whoever tests connects an account with
  their own token, and from then on sending, reacting and completing a card
  act on Mattermost as they do in production.
- **Asleep after 4 hours.** The project's sleep-mode matches `pr-*` and
  `staging`: asleep 4 hours after the last deploy, or 4 hours after being
  woken, also while in use. The page then shows a button to wake it. Data
  stays. A scheduled message that falls due while asleep goes out late, after
  waking. Once the preview is removed it never goes out.

GitHub starts no workflow for a PR with a merge conflict, so the label does
nothing until the conflict is resolved, and closing such a PR leaves its
preview behind. So does merging into a branch other than `beta`, which the
environment refuses. Remove it by hand:
`zadctl deployment delete pr-<number>`.

Set this up once, in this order:

1. **A key that is not production's.** Values on a component reach every
   deployment, previews included; a value on a deployment wins. So put
   `WAGGLE_SECRET_KEY` with its current value on the backend of `productie` and
   of `staging` first, then give the component `backend` a new key
   (`uv run waggle generate-secrets`). The other way round leaves production
   unable to read its own data. Without this step code in a preview can read
   the key that encrypts production's data and signs its sessions.
2. **Mark `productie` as "Productie"** in ZAD. Without the marking it counts as
   development, and the token below could change it.
3. **A token that cannot reach production**: under "Team", a service account
   with the role "Developer CI", and a token for it. A token expires, so note the
   date. The role creates, updates and removes deployments that are not production, `staging` included, and
   sets no environment variables.
4. **GitHub environment `preview`** with that token as the secret
   `ZAD_API_KEY`, and as deployment branches `refs/pull/*/merge` and `beta`
   (a merged PR is cleaned up on `beta`). Anyone who can push a branch here can
   change the workflow in their own PR and read this secret, which is why it
   must not be the project key. Without the secret the workflow fails and says
   so.
5. **Variable** `ZAD_PROJECT_ID`, the same one staging uses.

The images need no setup: `waggle-preview-backend` and
`waggle-preview-frontend` were public from the first push. The deploy job
checks that before it calls ZAD.

#### One-off ZAD setup

1. **GitHub** (repository Settings):
   - Merge commits and squash on, rebase off: "Rebase and merge" drops the
     commit signatures. The ruleset on `beta` allows the same two.
   - Environments `staging` (deployment branch `beta` only) and `productie`
     (deployment tags `v*` only), each with the secret `ZAD_API_KEY`. Without
     it the deploy step is a no-op.
   - Actions variables `ZAD_PROJECT_ID` and `ZAD_STAGING_DEPLOYMENT_NAME`.
     Optional: `ZAD_DEPLOYMENT_NAME` to override the production deployment
     name (default `productie`).
   - The images need no secret: the workflow pushes them to `ghcr.io` with its
     own token (`packages: write`). They have to be public: the
     deploy checks that and stops if they are not.
2. **Components** `backend` and `frontend` exist in the ZAD project, named as
   the workflow sends them. The upsert never creates a component: a name the
   project lacks fails the whole deploy with HTTP 400. One the project has but
   the deployment (`ZAD_DEPLOYMENT_NAME`, default `productie`) does not run yet
   gets attached. The image must be public (or set an image pull secret on the
   deployment).
3. **Production env** (on the `productie` deployment, Operations Manager UI):
   the real `WAGGLE_SECRET_KEY`, real OIDC, `WAGGLE_DRY_RUN=0`.
   `WAGGLE_ENVIRONMENT` stays on the image default `production`. **Never** set
   `WAGGLE_DEV_SYNTHETIC_AUTH` or `WAGGLE_ENVIRONMENT=development` here - that
   is a passwordless auth bypass; the backend refuses to boot on
   `production`+synthetic auth, but `development` would switch that very guard
   off. The dev login (`just preview`) is purely local.
4. **Image cleanup**: every push to `beta` adds a `:sha` image and no
   workflow removes old ones. Delete them by hand on the package page, and keep
   `latest`, the versions and whatever a deployment runs.

## Migrations that change a column type

Migrations run when the backend starts, so during a rolling update the new pod
commits its `upgrade head` while the old one is still handling traffic. For an
additive migration that is fine.

If a migration changes an **existing column type**, it may not be: the old image
then reads the database through its own, by now incorrect, assumptions. Whether
that actually breaks depends on the types involved, and the deciding question is
narrow - which casts does Postgres apply by itself? SQLAlchemy's asyncpg dialect
compiles a `String` parameter to `$n::VARCHAR`, so a target type that `pg_cast`
does not reach from `varchar` makes every write from the old pod fail, while one
it reaches implicitly (`varchar` to `text`) is harmless. Look it up per
migration rather than assuming; the same release can contain both kinds.

When a migration is not rolling-safe, the deploy is: scale the backend to **0
replicas**, wait until the old pod is gone, then start the new image. Count on
**no in-place rollback** - there is a `downgrade`, but putting the old image back
while the new one writes is not possible.

ZAD has no replica count to set. Zero exists only as *disabled* or *sleeping*
(`replicas = 0 if (is_disabled or is_sleeping) else 1`), and disabling is
reserved for the platform's own watchers. Sleeping is the one a person can
reach, through **"Deployment slapen"** on the deployment's page in the
Operations Manager. The CLI does not have it: `zadctl service sleep-mode` only
offers `status` and `wake`, because sleeping is a session-authenticated
admin/owner action.

So the deploy is:

1. `zadctl deployment describe <name>` - do not start a release into a
   deployment that is already `starting` or unhealthy.
2. "Deployment slapen" in the Operations Manager, and wait until the old pod is
   gone. A deployment slept by hand stays asleep until something wakes it: the
   sweeper only considers the `match` list in its `awake` branch. Take as long
   as you need here.
3. Push the tag. The deploy wakes it (`wake_on_rollout`, on the `REDEPLOY`
   event), the new pod starts, `_ensure_schema()` runs the migration and
   `wait-for-ready` goes green.

This needs sleep-mode `enabled` for the project; without it no button appears.
`zadctl service sleep-mode status <name>` answering anything other than "never
sleeps" means it is on. The `match` list does not gate the button - it only
selects what the sweeper puts to sleep on a deadline.

A second reason to check: `ALTER TABLE ... TYPE` on a type that needs a rewrite
takes an `ACCESS EXCLUSIVE` lock, and nothing sets a `lock_timeout`
(`_run_migrations` in `waggle/sync_runner.py`). During a rolling update it queues
behind the old pod's open transactions and blocks all access to that table
meanwhile.

**A release that is not rolling-safe says so in the CHANGELOG**, in a "Note when
rolling out" section under its version, together with any check query that has
to run against production data first. Write it as a `rollout` fragment in the
same PR as the migration; it ends up at the top of the release notes on its
own. Do that work before merging the release PR (see "Releasing").

## Operations Manager UI - services

### Service: `waggle-backend`

Image: see "Requirements".

Env vars (ZAD injects the marked ones automatically through service binding):

| Var | Value | By |
|---|---|---|
| `WAGGLE_SECRET_KEY` | 32-byte base64-url; through `uv run waggle generate-secrets` | Us (once, in the Operations Manager UI as a secret-type env var) |
| `DATABASE_SERVER_HOST` | Postgres host | ZAD (auto through service binding) |
| `DATABASE_SERVER_PORT` | Postgres port | ZAD (auto through service binding) |
| `DATABASE_SERVER_USER` | Postgres user | ZAD (auto through service binding) |
| `DATABASE_PASSWORD` | Postgres password | ZAD (auto through service binding) |
| `DATABASE_DB` | Postgres database | ZAD (auto through service binding) |
| `DATABASE_SCHEMA` | Postgres schema; mapped onto `search_path` through asyncpg `server_settings` | ZAD (auto through service binding) |
| `WAGGLE_OIDC_ISSUER` | `${OIDC_ISSUER}` | ZAD (auto) |
| `WAGGLE_OIDC_CLIENT_ID` | `${OIDC_CLIENT_ID}` | ZAD (auto) |
| `WAGGLE_OIDC_CLIENT_SECRET` | `${OIDC_CLIENT_SECRET}` | ZAD (auto) |
| `WAGGLE_PUBLIC_HOST` | `${PUBLIC_HOST}` (e.g. `https://waggle.rijksapp.nl`) | ZAD (auto) |
| `WAGGLE_ALLOWED_ORIGINS` | `${PUBLIC_HOST}` | Us |
| `WAGGLE_ENVIRONMENT` | `production` | Containerfile default |
| `WAGGLE_TRUSTED_PROXY_HOPS` | `1`: the ZAD router, which appends one `X-Forwarded-For` line. Leave `WAGGLE_FORWARDED_ALLOW_IPS` unset; it is no longer read | Containerfile default - see [zad-platform.md](zad-platform.md) §1 |
| `WAGGLE_DRY_RUN` | `0` for production (not the Containerfile default `1`). Note: the retention sweep deliberately also runs with `1`, so a dry-run environment cleans up old messages and cards too | Us |
| `WAGGLE_MAX_PARKED_BYTES_PER_USER` | Ceiling on parked attachments per user; default 1 GB | Us (only set it if you want to deviate) |
| `WAGGLE_AUDIT_RETENTION_DAYS` | Retention of `audit_events` in days; default 90. The nightly `audit_purge` loop deletes older rows | Us (only set it if you want to deviate) |
| `WAGGLE_SYNC_LOG_RETENTION_DAYS` | Retention of `sync_logs` in days; default 90, pruned on the same nightly tick | Us (only set it if you want to deviate) |
| `WAGGLE_LOG_LEVEL` | Application log level; default `INFO`. Never `DEBUG` in production: the OIDC flow then logs token claims, and volume grows sharply | Us (only set it if you want to deviate) |
| `WAGGLE_DOCUMENT_CONVERTER_URL` | `http://productie-converter:3000`, on the `productie` deployment only (see "Service: `converter`"). Unset turns the document preview off | Us (`zadctl env add -c backend --deployment productie`) |
| `WAGGLE_DOCUMENT_CONVERTER_USERNAME` / `_PASSWORD` | The converter's basic-auth credentials. Required in production: with a URL but without both, the preview stays off and the log says so | Us (`zadctl env add -c backend --deployment productie`) |
| `WAGGLE_DATA_DIR` | Directory for runtime data (parked attachments). Default `./data` -> `/app/data` under `WORKDIR`. Set it equal to the mount path of the volume | Us (only set it for a mount path other than `/app/data`) |

Probes:

```yaml
livenessProbe:
  httpGet: { path: /api/health, port: 8000 }
  initialDelaySeconds: 30
  periodSeconds: 10
  failureThreshold: 3
readinessProbe:
  httpGet: { path: /api/health, port: 8000 }
  initialDelaySeconds: 10
  periodSeconds: 10
  failureThreshold: 2
```

`/api/health` is task-aware: `503` when the DB is down or a background loop has
crashed. `failureThreshold: 3` on liveness gives 30s of grace for transient DB
blips.

### Service: `waggle-frontend`

Image: see "Requirements".

Env vars: none. The nginx config is static
(`containers/frontend/default.conf`); the CSP does not need a Keycloak origin
because the SPA talks exclusively to its own same-origin backend. (The former
`OIDC_ISSUER` var is gone.)

Probe: `GET /` (port 8080) - nginx serves the SPA index.

The frontend container has no `proxy_pass` to the backend; ZAD's HAProxy does
multi-path routing on a single hostname
([WDR-0002](wdr/0002-path-based-ingress.md)). Attach both components to the same
ingress with paths:

- `/api/*` → `waggle-backend`
- `/` → `waggle-frontend`

### Service: `converter`

Document previews (Word, ODF, PowerPoint) run in a Gotenberg/LibreOffice
component attached to the `productie` deployment only. Staging does not run it:
the feature is off there and the cards download. Security reasoning in
[security.md](security.md#office-document-previews), the decision in
[WDR-0018](wdr/0018-office-previews-through-a-converter-component.md).

Image: built from `containers/converter/Containerfile` (upstream Gotenberg,
pinned on tag and digest, all flags in its CMD) by the `converter` workflow
(`.github/workflows/converter.yaml`) and published as `waggle-converter`.
Waggle's own deploy jobs do not touch it.

Setting it up, once, in this order. The `zadctl` commands need `ZAD_API_KEY`
and `ZAD_PROJECT_ID`, and each rolls out what it changes. Step 1 has to be done
before step 5, the rest follows the order below.

1. **GitHub environment `converter`** (repository Settings), with `beta` as its
   only deployment branch and the secret `ZAD_API_KEY`, the same key as
   `productie`. It is separate because `productie` admits release tags only,
   and the converter rolls out from `beta`. Whoever can merge to `beta` and
   start a workflow can therefore put a converter in production.
2. Merge the PR that adds the converter. Its push to `beta` publishes
   `waggle-converter` to `ghcr.io` and fails while the package is private, as
   a new one is. Make it public in the package settings and re-run.
3. Define the component without attaching it to a deployment (attaching needs
   a pullable image and rolls out at once, step 5 does it), then set its real
   limits with an update:
   `zadctl component add converter --port 3000 --cpu-limit 500m --memory-limit 512Mi`
   and `zadctl component update converter --cpu-limit 1 --memory-limit 1Gi`.
   The update is what pins them: ZAD's nightly tuner leaves alone only a limit
   that was changed after creation, and lowers any other to about 1.5 times
   the observed peak. Gotenberg refuses a conversion before LibreOffice
   reaches the memory limit, so on a lowered limit ordinary documents come
   back as "te groot". Check in the portal after the first night that the
   limit is still `1Gi`.
   No `publish-on-web` service: without it there is no ingress, only a
   ClusterIP Service named `<deployment>-<component>`, here
   `productie-converter`, on port 3000. Set requests `50m` / `256Mi` in the
   portal, the CLI sets limits only.
4. On the component, the credentials and the probe:
   `zadctl env add -c converter GOTENBERG_API_BASIC_AUTH_USERNAME=<user> GOTENBERG_API_BASIC_AUTH_PASSWORD=@<file>`.
   Without both the container refuses to start. ZAD stores every env value
   encrypted and never shows it again.
   `@<file>` reads the value from a file, out of the shell history. Then
   `zadctl service config set health-check -c converter --set scheme=http --set liveness-path=/health --set readiness-path=/health`.
   Without it the platform only opens a TCP connection to port 3000. The
   liveness path also serves the startup probe, and `/health` answers without
   credentials.
5. Run the `converter` workflow with "Run workflow" on `beta`. It builds, runs
   the contract test, scans and publishes, then attaches `converter` to
   `productie` with that `:<sha>` image, checks that `productie` is healthy and
   runs it, and tags it `:production` for the nightly scan.
6. After the release that carries the preview code, point the backend at it,
   on `productie` only:
   `zadctl env add -c backend --deployment productie WAGGLE_DOCUMENT_CONVERTER_URL=http://productie-converter:3000 WAGGLE_DOCUMENT_CONVERTER_USERNAME=<user> WAGGLE_DOCUMENT_CONVERTER_PASSWORD=@<file>`,
   with the credentials from step 4. Until all three are set the preview stays
   off.

Updating: Dependabot checks every day and opens a PR of its own when Gotenberg
releases, without the three-day cooldown. Merge it, then run the workflow
again. Until that run, production and the nightly scan stay on the old image.
The converter is not part of a Waggle release.

Removing:
`zadctl env unset -c backend --deployment productie WAGGLE_DOCUMENT_CONVERTER_URL`
(the feature is off and cards download), then
`zadctl component delete converter --force` (`--force` because `productie`
still uses it, and it drops that attachment too). An upsert never removes a
component.

Memory, measured on Gotenberg 9.16: 8 MiB idle, about 60 MiB after a
conversion, 232 MiB peak over the contract test, which includes a 20 MB upload
and a timeout. A campaign of some 330 conversions on Gotenberg 8.39 peaked at
530 MiB. After an OOM kill ZAD raises the memory limit on its own, a pinned
one included, at most three times per rollout and never above 4096Mi. Check
the limit after any such event. The tuner and the pinning are read from the
platform's source (`RijksICTGilde/RIG-Cluster`, December 2026), not observed
on the cluster.

There are no replicas: one LibreOffice converts one file at a time
(`--libreoffice-restart-after=1`, queue of 2), and the backend allows one
conversion at a time and answers "busy" after waiting 5 s. LibreOffice stops
after 5 idle minutes. The next preview pays about 2 s of cold start. A
conversion that runs into the 20 s timeout is cut off, and the next one starts
on a fresh LibreOffice.

Licences: the published `waggle-converter` image redistributes the pinned
upstream Gotenberg image: Gotenberg (MIT), LibreOffice (MPL-2.0), Debian
trixie packages under various licences (including GPL and LGPL) and fonts. The
licence texts of the Debian packages, LibreOffice's among them, are in the
image (`/usr/share/doc/*/copyright`), and so are Gotenberg's own MIT text and
those of its Go modules (`/usr/share/doc/gotenberg`). The corresponding Debian
sources are available from the Debian archive for that release. Waggle's EUPL-1.2 covers only
Waggle's own files in the repository (the Containerfile, which adds only a
`USER` and the CMD, and the contract test), not the upstream software in the
image.

### Postgres version

**Production runs Postgres 17.** ZAD provisions Postgres with CloudNativePG; the
base `Cluster` is on `ghcr.io/cloudnative-pg/postgresql:17` and the production
overlay `odcn` patches storage, PDB and resources, but not the image. Source:
`RijksICTGilde/RIG-Cluster`, file
`infrastructure/bootstrap/infrastructure/postgresql/database/base/cluster.yaml`.

`compose.dev.yaml` pins the same major, so testing migrations locally is
representative. If ZAD ever diverges, that is the place to follow along.

It is a shared instance: Keycloak, Forgejo, OPI and all project and PR databases
sit on it, with 2Gi of memory and 2 CPU. A migration that rewrites a table holds
the lock on our own tables and does not affect other tenants, but CPU and I/O
are shared - schedule a heavy migration outside peak hours.

### Overriding Containerfile defaults

`containers/backend/Containerfile` sets:

```dockerfile
ENV WAGGLE_ENVIRONMENT=production \
    WAGGLE_TRUSTED_PROXY_HOPS=1
```

These `ENV` directives are only defaults *inside* the image. Env vars set per
service deployment in the Operations Manager UI **take precedence**.

Order of precedence (lowest -> highest):

1. Containerfile `ENV` (only what is in stage 2)
2. Service deployment env vars in the Operations Manager UI ← your place
3. `docker run -e VAR=...` when testing locally

So: set all vars from the table above with the real production values, and the
Containerfile defaults become irrelevant.

## Exit strategy

Nothing here binds Waggle to this platform.

The container images (`waggle-backend`, `waggle-frontend`) are standard OCI
images that run on any Kubernetes-like platform, the schema is plain Alembic
migrations with no CloudNativePG-specific SQL, and the env-var contract in
"Operations Manager UI - services" above is what any orchestrator has to
supply. The deploy itself is code, not clicks: `release-and-deploy.yaml` calls
`zad-actions/deploy` against the ZAD API with the components and their images
in the workflow, so another target means another deploy step, not a
reconstruction from this document. ZAD is itself an open-source orchestrator
on Kubernetes and can be run elsewhere.

What lives outside the repository is the per-environment wiring: the project
and deployment identifiers and the API key are GitHub variables and secrets.

The platform makes database and file backups, and they can also be triggered
by hand. Those exports load into any Postgres 17 of the same schema and any
volume of the same layout - `alembic upgrade head` brings an empty database to
the schema the dump expects, so restoring elsewhere is a restore, not a
conversion. The one step this repository cannot take on its own is getting the
export out: that is a request to the platform team.

## Persistent volume for runtime data

**Without this volume all parked attachments disappear on every deploy**, and
every release is a restart.

The backend parks attachments belonging to drafts and scheduled messages on disk
under `<data_dir>/outgoing-files/`, and only uploads them to Mattermost at the
moment of sending (that is how we sidestep MM's 7-day expiry for unattached
files). So a message you schedule on Monday keeps its attachment on that volume
all weekend.

In production the database lives in Postgres (through the ZAD service binding),
so the volume carries nothing but those attachments.

- **Path**: `data_dir` defaults to `/app/data` (`WAGGLE_DATA_DIR=./data` under
  `WORKDIR /app`). It is configurable: set `WAGGLE_DATA_DIR` equal to the mount
  path if you mount the volume elsewhere (for example `WAGGLE_DATA_DIR=/data` to
  keep it outside `/app` - the trade-off around a read-only `/app` is in issue
  #143).
- **Mount**: a persistent volume at that path on the backend component.
- **Uploads in flight**: an upload over 1 MB is written out in full to
  `<data_dir>/tmp` while it is read, and only encrypted into place afterwards.
  That is deliberately the volume and not the pod's own disk: those bytes would
  otherwise count towards `ephemeral-storage`, where the penalty is not an error
  but eviction of the pod. The files are unlinked immediately after creation, so
  nothing is left behind after a crash.
- **Write permissions**: the container runs non-root as uid **10001**
  (`waggle`). A freshly mounted volume shadows the `chown` from the image, so
  the root of the volume must be writable by uid 10001 - through
  `securityContext.fsGroup: 10001` or equivalent ownership. The app only writes
  on the first attachment upload (not at startup), so a healthy pod is no proof
  that the volume is writable; test with an upload or a one-shot job pod (see
  "Key rotation" for the job pod mechanism).
- **Size**: reckon with 10 attachments per message x the file limit of your
  Mattermost server (100 MB by default) x the number of open drafts and
  scheduled messages per user. `WAGGLE_MAX_PARKED_BYTES_PER_USER` (default 1 GB)
  bounds that per user, so the volume has to handle roughly `1 GB x number of
  users`, plus headroom - the upload route already refuses below 100 MB of free
  space. Note that this per-user ceiling is a soft limit: concurrent uploads can
  exceed it by a bounded amount (roughly `concurrency x per-file limit`). The
  global disk-full guard protects the volume; allow some headroom in the
  sizing. On top of that ceiling, budget another `concurrency x per-file limit`
  for uploads in flight (see above): those sit next to the final copy for a
  while.
- **Encryption and privacy**: attachment content is encrypted at the app level
  (Fernet, its own HKDF domain `waggle-parkedfile-v1`), so a volume snapshot or
  backup does not give the content away. Encrypt the volume itself as defence in
  depth. Attachments, notes and the text of drafts and scheduled messages may
  contain personal data (possibly special categories): record the processing in
  the processing register / the DPIA. [`privacy.md`](privacy.md) lists what
  Waggle stores, for how long, and what the operator still has to fill in.
- **Retention**: the user chooses per category whether and when Waggle cleans
  up: never, or after 30, 90, 180 or 365 days. New accounts default to 90 days;
  accounts predating this change are off until the user switches it on
  (otherwise the first nightly cleanup would have wiped years of archive before
  anyone had seen the setting). The daily `retention_sweep` then deletes
  finished outgoing messages (sent, cancelled, failed) including their
  attachments, plus completed and read cards without a note. Drafts and cards
  with a note always stay, regardless of age; users can find drafts again
  through "Concepten" in the menu. **Note**: every user can also switch cleanup
  off entirely, so storage limitation is not a system guarantee - size for
  accounts that clean up nothing. The 7-day cleanup applies, unchanged, only to
  *detached* attachments (chip removed, tab closed) that no message references
  any more; an attachment on a draft or scheduled message stays until the
  message is sent or deleted, even if it is scheduled months ahead.

This requirement used to live only in a comment in
`containers/backend/Containerfile`. That was too thin for something attachments
depend on: a comment is not configuration.

## Go-live checklist

One list, run before the first production deploy.

**Platform and ingress**

- [ ] **X-Forwarded-For handling**: the ZAD router appends its own
      `X-Forwarded-For` line after the client's, so the real peer is the
      rightmost entry, which `WAGGLE_TRUSTED_PROXY_HOPS=1` takes. Verify on
      the deployment through the rate limiter on `/api/auth/callback`, which
      allows 10 per minute per address and needs no pod log:

      ```bash
      H=https://waggle.rijksapp.nl/api/auth/callback
      for xff in 203.0.113.1 198.51.100.2 ""; do
        curl -s -o /dev/null -D - ${xff:+-H "X-Forwarded-For: $xff"} "$H" | grep -i x-ratelimit-remaining
      done
      ```

      9, 8, 7 means the forged values landed in one bucket; 9, 9, 9 means each
      bought a fresh one. Then, within the same minute, call it once from a
      second network: 9 means it has a bucket of its own, a low number means
      every client shares the router's address. See
      [zad-platform.md](zad-platform.md) §1.
- [ ] **Package visibility**: the `ghcr.io` packages set to `Public`: backend,
      frontend and, for document previews, `waggle-converter`. GitHub
      creates a package private, and a private one is indistinguishable from a
      missing one to ZAD ("image ontbreekt"). The deploy job asserts this before
      it calls ZAD, so a forgotten flip fails the release rather than
      production.
- [ ] **DNSSEC + IPv6 + RPKI**: a ZAD/SIDN responsibility for the
      `rijksapp.nl` zone, but we validate it through the internet.nl test (see
      smoke test). Confirm with the ZAD team that all three are active.

**Authentication**

- [ ] **Keycloak post-logout allowlist**: the realm config contains exactly
      `https://waggle.rijksapp.nl/account-verwijderd` and
      `https://waggle.rijksapp.nl/inloggen` in `Valid post logout redirect
      URIs`. No `*` or wildcards. This prevents an open redirect through the
      end-session flow.
- [ ] **`acr_values` (eIDAS level)**: confirm which LoA the ZAD Keycloak issues
      for our realm (`/substantial` or `/high`). Set
      `WAGGLE_OIDC_REQUIRED_ACR` accordingly. Waggle then requests and validates
      the level in both directions.

**Application config**

- [ ] **`WAGGLE_DRY_RUN=0`** in production. The Containerfile default is
      `WAGGLE_DRY_RUN=1` as a fail-safe: with it, the container writes **nothing**
      to Mattermost - scheduled posts, cleanup and reactions are logged but not
      executed. Note the retention sweep is deliberately exempt and runs either
      way, because deleting on privacy grounds is an obligation rather than a
      write to Mattermost.
- [ ] **`/.well-known/security.txt`**: a 301 redirect to
      `https://www.ncsc.nl/.well-known/security.txt` (by nginx, not the backend
      - this corrects a container-split bug). Verify with:
      `curl -I https://waggle.rijksapp.nl/.well-known/security.txt | grep -i location`

**Storage and data protection**

- [ ] Persistent volume attached at `data_dir` (default `/app/data`) and
      writable by uid 10001 - verified with a test upload or job pod, not just a
      healthy pod.
- [ ] Volume encrypted at rest (defence in depth alongside the app-level
      encryption), and the processing described in `docs/privacy.md` recorded
      in the processing register / DPIA.

**Accessibility**

- [ ] Manual accessibility test on the inbox, card detail, composer and
      settings. Automated checks cover 20 to 30 percent of the WCAG success
      criteria; axe alone is not enough.
- [ ] A published accessibility statement, with a link to it in the app. It
      carries the document-preview limitation: a converted PDF does not reflow
      (WCAG 1.4.10), and "Download" is the accessible route
      ([WDR-0018](wdr/0018-office-previews-through-a-converter-component.md)).

### Defaults we can go live with

None of the open platform questions block go-live. The defaults and why they are
safe:

| Item | Default | Rationale |
|---|---|---|
| `WAGGLE_TRUSTED_PROXY_HOPS` | `1` | The ZAD router appends exactly one `X-Forwarded-For` line; its source range is not available, so Waggle counts hops instead. See [zad-platform.md](zad-platform.md) §1 |
| `WAGGLE_OIDC_REQUIRED_ACR` | `` (empty) | ZAD issues no `acr` claim - check disabled |
| `WAGGLE_OIDC_CLIENT_AUTH_METHOD` | `client_secret_basic` | Platform constraint; see [WDR-0001](wdr/0001-oauth-client-authentication.md) |
| `WAGGLE_OIDC_REVALIDATE_INTERVAL_SECONDS` | `300` | How often a live session is re-checked at Keycloak; 0 disables it. See [security.md](security.md) |
| `WAGGLE_OIDC_REVALIDATE_GRACE_SECONDS` | `86400` | How long a session survives a Keycloak outage before requests get a 503 |
| Redirect URIs | wildcards through the Operations Manager UI template | Standard ZAD practice |
| Security headers | our nginx + ZAD's HAProxy combined | The browser honours the strictest; redundant but harmless |
| HSTS preload | our value gets through | The ZAD HAProxy sets the same value |

### Keycloak client: logout settings

Per environment, on the client in the ZAD Keycloak (Clients -> waggle -> Settings):

| Field | Value | Why |
|---|---|---|
| Front channel logout | Off | While it is on, Keycloak skips back-channel logout for the client entirely, whatever the URL says |
| Backchannel logout URL | `https://<host>/api/auth/backchannel-logout` | Empty means Keycloak never calls us and `POST /api/auth/backchannel-logout` is dead code |
| Backchannel logout session required | On | Puts `sid` in the logout token, which is what matches the exact `oidc_sessions` row |
| Backchannel logout revoke offline sessions | Off | Only adds a `revoke_offline_access` event to the token; we do not act on it, and deleting our own row is what ends the session |
| Admin URL | empty | With no back-channel URL, Keycloak would fall back to this one in its own pre-OIDC format, which we do not speak |

Staging and production are separate clients, so each carries its own host. Both
were set this way on 2026-09-20, and the back-channel path was verified on
staging the same day: a sign-out from the Keycloak console ends the Waggle
session at once.

Test it: log in, sign the session out from Users -> Sessions in the Keycloak
console, and refresh. You should land on the login page at once rather than
after the cookie goes idle; the attempt shows up as a `backchannel_logout`
audit event.

### Order of work

1. **Image publishing** to `ghcr.io`: works through CI
2. **Operations Manager UI** at ZAD: services + env vars. The image paths come
   from the workflow, not from the UI - `zad-actions/deploy` sets them on every
   deploy through its `components` input.
3. **`/api/health` smoke test** on the ZAD staging URL
4. **Internet.nl scan** on the production URL (expect a score of 80%+)
5. **File the issues** with the Digi Gilde team for optimisations (in parallel -
   not a go-live blocker; see [zad-platform.md](zad-platform.md))

## Key rotation

When `WAGGLE_SECRET_KEY` has to be swapped (compromise, periodic rotation, or on
first introduction of the non-zero salt):

1. Generate a new key: `uv run waggle generate-secrets` (locally or in an admin
   shell on the backend pod)
2. Stop the backend (or put it in maintenance mode)
3. Run the rotation:
   `uv run waggle rotate-keys --from <old-key> --to <new-key>`
   - Covers account tokens, OIDC tokens and the encrypted content columns
     (`cards.source_data`, `cards.notes`, `outgoing_posts.content`)
   - Idempotent: re-runs are safe
   - Prints a report of re-encrypted vs skipped
4. Update the Operations Manager UI:
   - `WAGGLE_SECRET_KEY` = `<new-key>`
   - `WAGGLE_SECRET_KEY_LEGACY` = `<old-key>` (for ~24h, for in-flight cookies
     and cached responses)
5. Restart the backend
6. After 24h: remove `WAGGLE_SECRET_KEY_LEGACY` from the Operations Manager UI

How it works: `MultiFernet` tries decrypting with both new AND legacy; encrypt
always uses new. All existing tokens have already been re-encrypted, but the
LEGACY window protects cookies and in-flight tokens that were issued before the
rotation and have not been revisited yet.

**NOTE**: without `WAGGLE_SECRET_KEY_LEGACY` after a fresh rotation, session
cookies of active users break (a forced re-login). That may be acceptable during
a security incident, but for a planned rotation the 24h window is the
user-friendly route.

### Running it on ZAD

The `rotate-keys` CLI needs access to the production Postgres, which is not
publicly reachable on ZAD. Three realistic options:

1. **A one-shot job pod (recommended)** - configure a second service in the
   Operations Manager UI with the same image, a service binding to Postgres, and
   `command: ["uv", "run", "waggle", "rotate-keys", "--from", "K1", "--to", "K2"]`
   plus `restartPolicy: Never`. Set both env vars `WAGGLE_SECRET_KEY` and
   `WAGGLE_SECRET_KEY_LEGACY`. The pod runs once, then delete it.
2. **Exec into the running backend pod** - through a shell feature in the
   Operations Manager UI, if available. The fastest route, but manual and with a
   risk of concurrent writes; scaling to 0 before running the CLI is safer.
3. **Lazy on-startup rotation in the backend** - not implemented in v1; it would
   block health probes for as long as the rotation takes.

## Smoke test after go-live

### Headers + endpoints

```bash
# All security headers present on the SPA response:
curl -sI https://waggle.rijksapp.nl/ | grep -E '^(strict-transport|content-security|x-frame|x-content-type|referrer|permissions|cross-origin-opener-policy|cross-origin-resource-policy)'
# Expect: all 8 headers (HSTS, CSP, X-Frame, X-Content-Type, Referrer-Policy,
# Permissions-Policy, COOP, CORP).

# HSTS on /api/* too (not just the SPA):
curl -sI https://waggle.rijksapp.nl/api/health | grep -i strict-transport
# Expect: max-age=31536000; includeSubDomains; preload

# security.txt redirect:
curl -sI https://waggle.rijksapp.nl/.well-known/security.txt | grep -iE '^(http|location)'
# Expect: 301 Moved Permanently + Location: https://www.ncsc.nl/.well-known/security.txt

# Health endpoint:
curl -s https://waggle.rijksapp.nl/api/health | jq
# Expect: {"status": "ok", "db": true, "tasks": {"sync": "running", ...}}
```

### Internet.nl conformance scan

```bash
# Web test (the mail test is not relevant - we run no mail server):
open https://internet.nl/site/waggle.rijksapp.nl/
# Expect at least an 80% score on:
# - HTTPS, TLS version + cipher suites
# - HSTS (including preload eligibility)
# - Security headers (all 8)
# - security.txt present
# - DNSSEC active on the rijksapp.nl zone
# - IPv6 dual stack
# - RPKI route origin validation
```

### Browser flow

- Login: https://waggle.rijksapp.nl -> redirect to Keycloak -> log in ->
  redirect back -> the inbox loads
- DevTools console: **no** CSP violations (`Refused to apply inline style`,
  `Refused to load script`, and so on)
- Logout through the account menu -> redirect to the Keycloak end session ->
  forwarded to `/inloggen`

### HSTS preload list submission (after 1 month of stability)

```
1. Verify that the HSTS header is set with the preload token: see the smoke test above
2. Open https://hstspreload.org/?domain=waggle.rijksapp.nl
3. Complete the eligibility check
4. Submit for inclusion in the Chromium preload list
```

NOTE: HSTS preload is hard to switch off (removal from the preload list takes
months, up to a Chrome version cycle). Only submit once the site is stable and
`includeSubDomains` really is correct.
