# Waggle backend

FastAPI service voor Waggle — zie root-level README voor projectinfo.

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
