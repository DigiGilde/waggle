import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright config voor end-to-end tests.
 *
 * We draaien een backend met gebundelde frontend in dev-mode met geseede env-vars:
 * - development -> cookie Secure=false zodat we via HTTP kunnen testen
 * - backend op poort 18190 (zie WAGGLE_E2E_PORT). Een hoge, ongebruikelijke
 *   poort om botsing te voorkomen met `just preview` op 8090 of een
 *   parallel-draaiende test-env op 8091.
 * - WAGGLE_DEV_SYNTHETIC_AUTH=1: tests minten een sessie via POST /api/auth/login
 *   zonder body (synthetic dev-user, geen Keycloak nodig).
 *
 * De webServer commands starten via test-helper scripts in tests/e2e/fixtures/.
 */
const E2E_PORT = Number(process.env.WAGGLE_E2E_PORT ?? 18190);

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  // CI runs share host network and CPU with sibling jobs, so first-paint
  // timing can spike past Playwright's default 5s expect-timeout. Two
  // retries absorb that without masking real regressions; locally tests
  // run on first try and `retries: 0` keeps fast failure feedback.
  retries: process.env.CI ? 2 : 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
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
  webServer: {
    command: `WAGGLE_E2E_PORT=${E2E_PORT} bash tests/e2e/fixtures/start-stack.sh`,
    port: E2E_PORT,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
