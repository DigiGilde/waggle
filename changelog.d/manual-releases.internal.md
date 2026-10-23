An ordinary merge to `main` goes to staging; a release is a PR from
`just release-prepare`, and merging it tags and deploys. What a PR changes
goes in fragments in `changelog.d/`, changelog and in-app note alike, so open
PRs no longer collide in CHANGELOG.md.
