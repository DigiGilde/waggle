Renovate refreshes `package-lock.json` weekly too, so transitive npm
dependencies move along. Direct dependencies are pinned exactly, so that
refresh cannot move them: each one moves only as a named Renovate update.
