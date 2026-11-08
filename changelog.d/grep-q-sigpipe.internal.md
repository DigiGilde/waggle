The `release-scripts` CI job no longer fails at random on a busy runner: its
changelog checks piped into `grep -q`, which can fail the pipe with SIGPIPE.
