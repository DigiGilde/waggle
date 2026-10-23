# Changelog fragments

What a pull request changes goes in a file of its own here, not in
[CHANGELOG.md](../CHANGELOG.md): one for the changelog, and one for the in-app
release notes when users should hear about it. Two pull requests open at the
same time then never write to the same file. `just release-prepare` turns the
fragments into the next release and deletes them; see
[docs/deployment.md](../docs/deployment.md#releasing).

A fragment is named `<slug>.<kind>.md`, for example
`postvak-reply-drafts.added.md`. The slug is a short name of your choosing:
lowercase letters, digits and hyphens, no slash, so not a branch name like
`fix/foo` as is. It only has to be unique while the fragment exists, and never
appears in CHANGELOG.md; two fragments of one change can share it. The kind
decides where the text goes:

| Kind | Goes to | When |
|---|---|---|
| `rollout` | CHANGELOG.md, "Note when rolling out" | Something to do or check before this release goes to production: a migration that is not rolling-safe, a query to run first. Shown above everything else. |
| `added` | CHANGELOG.md, "Added" | Something users can do that they could not before. |
| `improved` | CHANGELOG.md, "Improved" | Something that already existed works or reads better. |
| `fixed` | CHANGELOG.md, "Fixed" | A bug is gone. |
| `internal` | CHANGELOG.md, "Under the hood" | CI, dependencies, security hardening, infrastructure. |
| `note` | The in-app "Waggle is bijgewerkt" banner and "Nieuw in Waggle" page | A change users should hear about. |

Any other name, or an empty file, fails CI (`changelog-check.sh`). One change,
one changelog fragment; a change that is both added and fixed picks the kind a
user would notice.

**Changelog fragments** hold only the text, without a leading `- `: the release
makes it a bullet and indents the lines after the first. Write it like the rest
of CHANGELOG.md: English, terse, wrapped at about 76 columns, Dutch UI strings
quoted as they appear (`"Concepten"`). Under each heading the entries appear in
the order they were merged.

**A `note`** is Dutch: a `#### heading` per feature and a short paragraph on
what the user can do now, in the words of the interface. Fixes and "Under the
hood" items get none. The release joins the notes, in the order they were
merged, into `frontend/src/content/releases/<version>.md`.

Reorder, reword or merge any of it in the release PR.

`just changelog-draft` shows what the next release would say. Docs-only changes
need no fragment.
