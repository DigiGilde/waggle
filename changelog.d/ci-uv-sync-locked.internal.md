CI installs the backend with `uv sync --locked`, so a `uv.lock` that no longer
matches `pyproject.toml` fails the build instead of being re-resolved silently.
