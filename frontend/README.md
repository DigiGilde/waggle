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

- `public/` - bestanden die Vite ongewijzigd naar `dist/` kopieert en die dus
  vanaf de root van de site worden geserveerd.

Zie `.claude/CLAUDE.md` in de repo-root voor de volledige conventies.

## `public/redoc.standalone.js`

De API-referentie op `/api/docs` wordt door de backend gerenderd, maar laadt
haar script hiervandaan. De backend stuurt `script-src 'self'` mee en beide
componenten hangen aan één hostnaam, dus een CDN wordt geblokkeerd; het bestand
in de backend-image zetten zou elke deployment een megabyte laten meedragen voor
een pagina die de meeste nooit openen.

Bewust meegeleverd in plaats van als npm-dependency: `redoc` sleept twee dozijn
transitieve pakketten mee om een bestand te bouwen dat wij alleen kopiëren. Wat
hier staat is het kant-en-klare release-artefact.

- Versie: **2.5.0**, van `https://cdn.redoc.ly/redoc/v2.5.0/bundles/`
- Integriteit: `sha384-4vOjrBu7SuDWXcAw1qFznVLA/sKL+0l4nn+J1HY8w7cpa6twQEYuh4b0Cwuo7CyX`
- Licentie: MIT, zie `redoc.standalone.js.LICENSE.txt`

`src/lib/redocBundle.test.ts` pint die hash vast, zodat een afgebroken download
of een herformattering de suite laat falen. Upgraden: bundel plus LICENSE-bestand
opnieuw downloaden, versie en hash hierboven én in de test bijwerken, en
`/api/docs` openen om te zien dat het nog rendert.

Vier pre-commit-hooks (`check-added-large-files`, `end-of-file-fixer`,
`trailing-whitespace`, `mixed-line-ending`) slaan dit bestand over en eslint
negeert het: het is een artefact van derden en moet byte voor byte gelijk
blijven aan de upstream-versie.
