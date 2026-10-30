Renovate refreshes `package-lock.json` weekly too, so transitive npm
dependencies move along with the direct ones. `@nldd/design-system` is pinned
exactly, so that refresh cannot move it past its own reviewed lane.
