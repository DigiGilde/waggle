Supply-chain hardening: a failed nightly scan now really opens its issue,
gitleaks scans the full git history in CI, `pre-commit` and `bandit` are
locked in `uv.lock` and audited, npm runs no install scripts, and Renovate
holds new npm and PyPI releases back for three days (except security fixes
and lock file maintenance).
