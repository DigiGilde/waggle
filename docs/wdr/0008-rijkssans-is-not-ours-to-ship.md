# WDR-0008: Waggle does not ship RijksSans

- **Status**: Accepted
- **Date**: 2026-08-18

## Context

The NLDD design system is built for Rijksoverheid publications and ships
RijksSans, its own typeface, as the default of
`--primitives-font-family-sans-serif`. RijksSans's `NOTICES.md` restricts its
use to Rijksoverheid publications and to work commissioned by the
Rijksoverheid. Waggle depends on NLDD for its component library and its
design tokens, but Waggle itself is neither: adopting NLDD's styling
wholesale would silently pull in a font the project has no licence to
distribute.

## Decision

Keep RijksSans out of the running app and out of the built image, with two
independent layers, because either one alone leaves a gap the other closes:

- **A token override in `tokens.css`** sets
  `--primitives-font-family-sans-serif: system-ui, sans-serif` at the root of
  the family chain, instead of NLDD's own `RijksSans, system-ui, sans-serif`.
  This is the only thing that keeps `vite dev` off RijksSans: the build
  plugin below does not run there, so nothing else would stop the dev server
  from rendering in the licensed font.
- **`fontTuningPlugin`** (`vite.config.ts`) strips the `@font-face` rules and
  deletes the woff2 assets from the production bundle in `generateBundle`, a
  build-only hook, and errors if a RijksSans face survives the strip. This is
  what stops the licensed files from being *redistributed* inside the
  container image; the token override alone does not remove them from the
  bundle, it only stops them being selected.

Waggle deliberately does not switch to NLDD's `system-font` entry point as a
shortcut: that stylesheet is `global.css` minus `rijksoverheid-fonts.css`,
and it also drops the JetBrains Mono faces Waggle keeps for code (freely
licensed, unaffected by this decision).

## Consequences

- Two places to keep in sync on an NLDD bump: a token rename or a new
  RijksSans-carrying entry point can silently reopen the gap either layer is
  meant to close (this happened once already - 0.8.75 removed the
  `-fallback` tokens the override used to reference, which collapsed the
  whole font chain to a UA default; see `src/styles/nlddTokens.test.ts`).
- Removing the token override puts `vite dev` back on RijksSans, with no
  build step to catch it - a developer would not notice from the app looking
  fine, only from checking which font actually rendered.
- Removing or bypassing `fontTuningPlugin` ships the licensed woff2 files
  inside the container image, which is the actual distribution the licence
  forbids; a passing build with the plugin skipped would look identical from
  the outside.

## Revisit when

RijksSans's licence terms change to permit reuse outside Rijksoverheid work,
or Waggle itself becomes work commissioned by the Rijksoverheid. Until then,
both layers stay, and an NLDD bump that touches font tokens or entry points
needs a visual check, not just a green build (see the "design-system bump"
gotcha in `.claude/CLAUDE.md`).
