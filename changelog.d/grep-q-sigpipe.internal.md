The `release-scripts` job no longer fails at random on a busy runner, and the
`npm audit` step no longer retries a report it already had: both piped into
`grep -q` under `pipefail`.
