import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright config voor end-to-end tests.
 *
 * We draaien een backend met gebundelde frontend in dev-mode met geseede env-vars:
 * - development -> cookie Secure=false zodat we via HTTP kunnen testen
 * - backend vanaf poort 18190 (zie WAGGLE_E2E_PORT), oplopend per worker. Een
 *   hoge, ongebruikelijke poort om botsing te voorkomen met `just preview` op
 *   8090 of een parallel-draaiende test-env op 8091.
 * - WAGGLE_DEV_SYNTHETIC_AUTH=1: tests minten een sessie via POST /api/auth/login
 *   zonder body (synthetic dev-user, geen Keycloak nodig).
 *
 * Geen `webServer` hier: elke worker start zijn eigen stack via de fixture in
 * tests/e2e/fixtures/stack.ts, en specs importeren `test` daaruit.
 */
const E2E_PORT = Number(process.env.WAGGLE_E2E_PORT ?? 18190);
// Each worker runs its own backend + database (fixtures/stack.ts) on
// E2E_PORT + workerIndex, so a worker costs a uvicorn and a Chromium. Two on
// CI: one push fans out to thirteen jobs on a runner of capacity two, and a
// Chromium that loses that fight dies mid-test ("session closed").
const WORKERS = Number(process.env.WAGGLE_E2E_WORKERS ?? (process.env.CI ? 2 : 3));

export default defineConfig({
  testDir: './tests/e2e',
  // Tests that run in 1-2s here were timing out at 33-35s under CI load.
  timeout: process.env.CI ? 60_000 : 30_000,
  // Per file, not per test: a spec's tests may build on each other, and a
  // file is small enough that this already balances across workers.
  fullyParallel: false,
  workers: WORKERS,
  globalSetup: './tests/e2e/fixtures/global-setup.ts',
  // CI runs share host network and CPU with sibling jobs, so first-paint
  // timing can spike past Playwright's default 5s expect-timeout. Two
  // retries absorb that without masking real regressions; locally tests
  // run on first try and `retries: 0` keeps fast failure feedback.
  retries: process.env.CI ? 2 : 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    // Overridden per worker by the stack fixture; this is the fallback for a
    // test that does not use it.
    baseURL: `http://127.0.0.1:${E2E_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
