# WDR-0017: NLDD stays imported per component, for size alone

- **Status**: Accepted
- **Date**: 2026-11-14
- **Supersedes**: [WDR-0005](0005-nldd-a-la-carte-imports.md)

## Context

WDR-0005 chose per-component imports for two reasons: the barrel was one
pre-bundled chunk that nothing could tree-shake, and it could not be mixed with
subpath imports, because both defined the same tags and the second definition
threw.

NLDD 0.21.0 removed the second reason. The main entry
(`dist/components/index.js`) is now a list of re-exports of the same modules the
subpaths load, so mixing the two no longer throws. That was WDR-0005's trigger
to revisit.

The first reason still holds. Every module defines its tag when it is imported,
and the package declares no `sideEffects`, so a bundler keeps every module the
main entry names. Measured with NLDD 0.23.0 and a minified Vite library build,
dependencies bundled and `nldd-text-editor` in both: the main entry comes to
3033 kB, the 51 subpaths Waggle uses to 2269 kB.

## Decision

`src/main.ts` keeps importing one subpath per component it renders, and
`src/nlddImports.test.ts` keeps forbidding the main entry. The reason is bundle
size; mixing the two would now work.

## Consequences

Adding a component still takes two steps, and forgetting the second is still a
test failure rather than an empty box. Nothing else changes: the guard, its
non-transitive resolution and its coupling to NLDD's `exports` map stay as
WDR-0005 describes them.

## Revisit when

NLDD marks its modules free of side effects and registers tags in a way a
bundler can drop, or the main entry costs about the same as the subpaths in a
measured build.
