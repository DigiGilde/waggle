# Waggle backend

FastAPI service for Waggle - see the root-level README for project info.

## Dev

```bash
uv sync
uv run uvicorn waggle.main:app --reload
```

## Tests

```bash
uv run pytest
```

## Admin

```bash
uv run waggle generate-secrets
```
