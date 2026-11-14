# WDR-0005: NLDD imported per component, not through the barrel

- **Status**: Superseded by [WDR-0017](0017-nldd-imports-stay-per-component.md)
- **Date**: 2026-08-09

## Context

Waggle loaded the design system with a single `import '@nldd/design-system'`.
That entry resolves to `dist/components/components.js`, which is not a re-export
list but one pre-bundled chunk: every component the design system ships, with
lit, Floating UI and CodeMirror 6 inlined into it. Nothing tree-shakes out of a
chunk like that. Waggle renders 39 of the roughly 90 elements, so most of it was
dead weight - at the time including the whole CodeMirror editor stack, which no
Waggle code referenced then. (It does now: WDR-0006 put the composer on
`nldd-text-editor`, which is loaded through its own subpath and shares one copy
of CodeMirror with Waggle's own extensions, since the element imports
`@codemirror/*` as bare specifiers. Paying for it deliberately through one
import is the point of this record; paying for it inside a bundle nothing could
tree-shake was not.)

Measured on an otherwise identical tree, the barrel cost 3202 kB of JavaScript
(911 kB gzip) against 1845 kB (530 kB) for per-component imports: 42% of the
shipped bundle, and the entry chunk alone dropped from 2726 kB to 1535 kB raw.

There is a second, harder reason. The barrel and the per-component builds are
separate artefacts that both call `customElements.define('nldd-icon', ...)`, and
the second call throws. So a single subpath import cannot be added alongside the
barrel - it is all or nothing. The per-component builds also import
`@codemirror/*` as externals where the barrel inlines them, so any consumer
extension built against the npm copy would target a different instance of the
library than the component uses. Both facts together mean the barrel forecloses
ever extending an NLDD editor.

## Decision

`src/main.ts` imports the 34 subpaths that cover the 39 `nldd-*` elements Waggle
renders, instead of the barrel. `src/nlddImports.test.ts` guards it: it scans
the templates for tags and resolves each import through the package's own
`exports` map to the tags that module actually defines, so a rename upstream
fails the test rather than leaving a stale constant behind.

That resolution is deliberately **non-transitive**. `./icon-button` happens to
pull in `nldd-icon`, and counting that would let a tag we render lose its own
registration when NLDD reshuffles an internal import. A deliberately-wrong probe
passed under a transitive check and failed under this one.

Note the subpaths are per source module, not per tag: `./menu` also defines
`nldd-menu-item` and `nldd-menu-divider`, `./form-field` also defines
`nldd-form-field-help-text`.

## Consequences

Adding a component now takes two steps instead of one, and forgetting the second
is a test failure rather than a silent empty box. That is the trade: a little
friction for every new component, against 42% of the bundle and the ability to
extend an NLDD editor at all.

The guard couples us to the shape of NLDD's `exports` map and dist layout. If
either changes the test breaks loudly, which is the intended failure mode - the
alternative is a hardcoded map that rots quietly.

## Revisit when

NLDD ships a barrel that tree-shakes (an ES module re-export list rather than a
pre-bundled chunk), or documents a supported way to mix the barrel with subpath
imports. At that point the friction buys nothing and the single import is
simpler.
