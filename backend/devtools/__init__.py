"""Dev-only tooling. Deliberately outside the `waggle` package so it is NOT
copied into the production container image (Containerfile copies `waggle`
only) and stays out of the runtime import surface."""
