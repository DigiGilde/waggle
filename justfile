default:
    @just --list

# --- Dev ---
dev-backend:
    cd backend && uv run uvicorn waggle.main:app --reload --port 8000

dev-frontend:
    cd frontend && npm run dev

# --- Linting & tests ---
lint: lint-backend lint-frontend

lint-backend:
    cd backend && uv run ruff check . && uv run ruff format --check .

lint-frontend:
    cd frontend && npm run lint

test: test-backend test-frontend

test-backend:
    cd backend && uv run pytest -n auto

test-frontend:
    cd frontend && npm run test && npm run build

# --- Coverage ---
# Backend: fail_under=100 lives in pyproject.toml, so a drop here fails the
# recipe the same way CI does. HTML report opens at backend/htmlcov/index.html.
# Frontend: no thresholds yet - report opens at frontend/coverage/index.html.
coverage: coverage-backend coverage-frontend

coverage-backend:
    cd backend && uv run pytest -n auto --cov=waggle --cov-report=term-missing --cov-report=html --cov-report=xml

coverage-frontend:
    cd frontend && npm run test:coverage

# --- Generated types ---
# Regenerates frontend/src/types/api.generated.ts from the backend's OpenAPI
# document. The recipe itself lives in frontend/package.json, so CI runs the
# same one.
gen-types:
    cd frontend && npm run gen:types

# --- Releases ---
# Show what the next release says, changelog and in-app notes, from changelog.d/
changelog-draft:
    @echo "--- Changelog, next release ---"
    @bash scripts/release/changelog-render.sh next
    @echo
    @echo "--- In-app notes, next release ---"
    @notes="$(bash scripts/release/changelog-render.sh --notes)"; if [ -n "$notes" ]; then printf '%s\n' "$notes"; else echo "(none)"; fi

# On main: commit the fragments as a new release on branch release/<tag> and open its PR
release-prepare *tag:
    bash scripts/release/release-prepare.sh {{tag}}

# Fallback for the release-tag workflow: on main, push the tag of a merged release PR
release-tag:
    bash scripts/release/release-tag.sh

# --- Admin ---
admin-generate-secrets:
    cd backend && uv run waggle generate-secrets

# --- Dev seed ---
dev-seed:
    cd backend && uv run python -m devtools.dev_seed

# Fake Mattermost on :18065 for multi-server preview testing. Connect it in
# Settings with base-URL http://<host>:18065/api/v4 and any token. Requires
# the preview/backend to run with WAGGLE_DEV_ALLOW_INSECURE_BASE_URL=1.
fake-mm:
    cd backend && uv run python -m devtools.fake_mm

# --- Preview ---
# Build the frontend and start the backend serving the bundled static output.
# Requires WAGGLE_SECRET_KEY in ../.env or environment.
preview:
    cd frontend && VITE_DEV_LOGIN=1 npm run build
    cd backend && WAGGLE_STATIC_DIR=$(pwd)/../frontend/dist uv run uvicorn waggle.main:app --host 0.0.0.0 --port 8090

# --- Containers ---
# Build both production images locally (requires podman or docker).
containers-build:
    podman build -f containers/backend/Containerfile -t waggle-backend:dev .
    podman build -f containers/frontend/Containerfile -t waggle-frontend:dev .

# --- Utilities ---
urls:
    @echo "Backend API:      http://localhost:8000"
    @echo "Backend API docs: http://localhost:8000/docs"
    @echo "Frontend (dev):   http://localhost:5173"
    @echo "Preview (prod):   http://localhost:8090"
