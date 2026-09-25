# WDR-0014: Vue for the application, NLDD for the components

- **Status**: Accepted
- **Date**: 2026-09-25

## Context

The frontend has been Vue since the first commit (2026-05-11). The choice was
made then and never written down. It came up again when `nldd-notification`
could not be rendered from a Vue template (#434): the design system is built on
Lit, so why is Waggle not?

The two do different jobs. NLDD is a set of web components: custom elements,
written with Lit, that any page can use as plain HTML. Lit is a library for
writing one such element: a template and reactive properties for a single
component. By design it has no router, no data layer and no application state.

Waggle is an application, and its frontend leans on exactly those layers:

- Vue Router for the pages (`/leeslijst`, `/instellingen`, ...);
- TanStack Vue Query for every API call, its cache and its refetching;
- Vue's reactivity, and 28 composables for keyboard navigation, focus,
  seen-tracking and module-level stores;
- 93 single-file components with `<script setup>`, type-checked by `vue-tsc`;
- Vitest with `@vue/test-utils`.

NLDD supports this pairing directly. It ships Vue template types
(`@nldd/design-system/vue`), which `src/nldd-types.d.ts` loads, so an invalid
attribute value on an `nldd-*` element fails the typecheck.

## Decision

Waggle builds its application in Vue and renders NLDD's elements inside it as
custom elements (`isCustomElement` for `nldd-*` in `vite.config.ts` and
`vitest.config.ts`). It does not adopt Lit as its own component model.

Where Waggle extends an NLDD element, it does so in NLDD's own terms:
`WaggleTextEditor` subclasses `NLDDTextEditor` and registers as
`waggle-text-editor` (WDR-0006). That is the one piece of Waggle code that is a
Lit element, and it is one because the element it extends is.

### Why not Lit

- **Lit would replace only the component layer.** Routing, data fetching,
  state and the test setup would each have to be chosen and wired together by
  hand; Vue and its ecosystem supply them.
- **NLDD's use of Lit is an implementation detail of NLDD.** Its elements are
  consumed through the platform's custom-element API, which is the same from
  Vue, from Lit or from plain HTML. Using the design system's internal library
  gives a consumer of its elements nothing it needs.
- **Switching would not remove the friction we have.** Part of it is Vue's own
  (the boolean binding and the template types, below). The largest part is not:
  an element that moves itself out of its parent breaks any renderer that keeps
  track of where it put its children. A Lit application rendering
  `nldd-notification` from a template would likely meet the same problem; that
  is expected, not tested.
- **The cost is a rewrite of the whole frontend** for no change a user would
  see.

## Consequences

Vue treats NLDD's elements as foreign custom elements, and that boundary has
sharp edges. Each is documented in `.claude/CLAUDE.md`:

- A `false` boolean binding is written as `setAttribute(key, "false")` before
  the element upgrades, and NLDD reads that as true. Bind `cond || undefined`.
- `strictTemplates` is off, because NLDD's generated types reject `data-testid`,
  `slot`, `on*` and `id`. So a misspelled prop name is not caught, and `aria-*`
  never type-checks.
- NLDD elements do not boot in happy-dom. Component tests run against stubs
  (`src/test-setup.ts`), and events through an `nldd-*` ancestor are unreliable
  there.
- An element that places itself cannot be rendered from a template.
  `nldd-notification` joins NLDD's shared region, which breaks a keyed
  `v-for`, so Waggle's notification bus creates the element by hand (#434). A
  `show()` API in NLDD, requested upstream, would remove that code.

In return, NLDD updates reach Waggle as a dependency bump, and the application
layer keeps mature tools that most frontend developers already know.

## Revisit when

- NLDD ships application-level building blocks that Waggle would adopt as a
  whole (a router or app shell; `nldd-app-view` is not adopted yet), making a
  Lit application a smaller step than it is now.
- NLDD stops shipping Vue template types, or the boundary friction grows past a
  handful of documented workarounds, for example more elements that manage
  their own place in the DOM.
- The frontend is to be rewritten for another reason anyway.
