# Waggle frontend

Vue 3.5 (Composition API + `<script setup>`) + Vite + TypeScript +
TanStack Vue Query + Vue Router + NLDD design-system (Lit web-components).

## Scripts

```bash
npm install
npm run dev         # Vite dev-server op :5173 (proxy naar backend op :8000)
npm run build       # vue-tsc typecheck + Vite build naar dist/
npm run typecheck   # alleen vue-tsc
npm run lint        # eslint
npm run test        # vitest run (component + lib unit tests)
```

E2E-tests (Playwright):

```bash
npx playwright install chromium    # eerste keer
npx playwright test                # draait via tests/e2e/fixtures/start-stack.sh
```

## Layout

- `src/routes/` - top-level pages (`Focus.vue`, `ReadingList.vue`, `Settings.vue`, `Login.vue`).
- `src/components/` - feature-componenten, gegroepeerd per domein
  (`cards/`, `composer/`, `focus/`, `scheduling/`, `sections/`, `topnav/`, `settings/`, `nldd/`).
- `src/composables/` - herbruikbare reactive helpers (`use*` patroon).
- `src/lib/` - framework-agnostische logic (markdown-render, focus-section-partitionering, mm-link-helpers).
- `src/stores/` - composables met module-level `ref`-state (`focusSections.ts`, `theme.ts`).
- `src/api/` - TanStack Vue Query hooks + fetch-client.
- `tests/e2e/` - Playwright-tests + start-stack-fixture.

Zie `.claude/CLAUDE.md` in de repo-root voor de volledige conventies.
