# Contributing to Waggle

Waggle is an individually maintained experiment, published for learning
purposes. Contributions, feedback and discussion are very welcome. Because the
project has no official support, though, it may take a while before you get a
response.

> Read the [README disclaimer](README.md#waggle) first - there are deliberate
> limitations around information security, privacy and architecture that are
> not going to be resolved through a PR.

## Opening issues

- Bugs, questions and feature suggestions: open an issue through the
  **Issues** tab at the top of this repo.
- **Security findings do not** belong on the issue tracker. Follow
  [`SECURITY.md`](SECURITY.md) for the CVD route through the NCSC.

For a bug report, gather the relevant information; think of:

- steps to reproduce the problem,
- expected versus actual behaviour,
- browser and Mattermost version,
- relevant console or backend logs (without tokens or personal data).

## Running locally

See the [README quickstart](README.md#dev-quickstart) and the
[justfile](justfile). In short:

```bash
cd backend && uv sync
cp .env.example .env
uv run waggle generate-secrets   # fill in WAGGLE_SECRET_KEY in .env
uv run uvicorn waggle.main:app --reload --port 8000

cd frontend && npm install && npm run dev   # :5173
```

Or `just preview` for a bundled, production-like run on `:8090`.

### Debug flag: Mattermost dry run

For local testing or UI work against a snapshot of production data without
accidentally writing to your real Mattermost account, you can set the following
debug flag in `backend/.env`:

```
WAGGLE_DRY_RUN=1
```

What this does:

- `cleanup_loop` does not start (no unsave to MM)
- `scheduled_loop` does not start (no scheduled messages are sent)
- `POST /api/cards/<id>/reply`, adding/removing reactions and file upload
  return HTTP 503 with the message `WAGGLE_DRY_RUN=1`
- Sync (reading saved posts, avatars, file downloads) keeps working normally

Intended for local work and CI, not for production. The default is `False`.

## Running the tests

```bash
just test                                     # backend + frontend build
cd backend && uv run pytest -x -q             # backend only, fail fast
cd frontend && npm run typecheck              # vue-tsc, not plain tsc
cd frontend && npm run build                  # build (runs typecheck first)
cd frontend && npm run lint                   # ESLint (see open issues)
```

The typecheck has to be `vue-tsc` (`npm run typecheck`). Plain `tsc` skips
`.vue` templates and passes an invalid component prop without complaint.

CI runs pre-commit, pytest (`-n auto`) and the frontend build on every PR and
on pushes to `main`; see `.forgejo/workflows/ci.yml`.

## Code conventions

Code, code comments and documentation are in English; the user-facing interface
strings are in Dutch.

For the detailed patterns (collapsible headers, markdown rendering, security
primitives, DnD position renumbering, typography, commit style, and so on)
[`.claude/CLAUDE.md`](.claude/CLAUDE.md) is a good starting page - it collects
what is useful to know when you dive into this codebase.

## Code of conduct

By contributing to this project you agree to our
[Code of Conduct](CODE_OF_CONDUCT.md).

## PR checklist

- [ ] Tests (backend + frontend) pass locally.
- [ ] No secrets, tokens or personal data in code, fixtures or commit messages.
- [ ] No change to crypto domains in `backend/waggle/crypto.py` without a
      **new versioned domain string** (`waggle-<x>-v2`); see the HKDF section
      in CLAUDE.md.
- [ ] Schema changes as an Alembic revision (`uv run alembic revision
      --autogenerate`), with the model change and the revision in the same
      commit. `_ensure_schema()` applies `upgrade head` on the next start.
- [ ] Fragments in [`changelog.d/`](changelog.d/README.md) for a product
      change: a changelog entry (`<slug>.<kind>.md`, English, for
      `CHANGELOG.md`, with kind `rollout`, `added`, `improved`, `fixed` or
      `internal`; the README says which to pick) and, when users should hear
      about it, a release note (`<slug>.note.md`, Dutch, for the in-app
      "Nieuw in Waggle"). Both `CHANGELOG.md` and the in-app notes are written
      only by a release.
- [ ] A decision that is expensive to reverse gets a record in
      [`docs/wdr/`](docs/wdr/README.md) rather than a comment. That README has
      the format and the list of decisions still owed one.
