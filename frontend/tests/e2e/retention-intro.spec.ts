/**
 * Retention-intro banner: mounted under the menu on '/' and '/leeslijst',
 * shown once to accounts that predate the retention feature (both retention
 * fields still null). "Ruim berichten op na 90 dagen" writes both fields to 90
 * and dismisses the hint permanently; "Sluit dit bericht" only dismisses.
 *
 * RetentionIntroBanner.vue uses `data-test` attributes, not `data-testid`, and
 * playwright.config.ts does not remap Playwright's testIdAttribute - so this
 * spec queries them via a plain attribute locator rather than getByTestId.
 */
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/stack';

import { login } from './fixtures/login';

/**
 * Existing-account state: both retention categories off, intro hint unseen.
 * The settings PUT has to come before the hints-reset: a PUT that supplies a
 * retention field marks the intro hint seen, which is exactly what keeps the
 * banner away from a user who chose "Niet opruimen" themselves.
 */
async function resetRetentionIntroState(page: Page) {
  const off = await page.context().request.put('/api/settings', {
    data: { retention_finished_posts_days: null, retention_completed_cards_days: null },
  });
  expect(off.ok()).toBe(true);

  // The e2e backend serves one shared database for the whole test run, so
  // an earlier test (or a retry of this one) may already have dismissed
  // the hint. Reset it via the dev-only endpoint so this test's outcome
  // does not depend on what ran before it.
  const reset = await page.context().request.post('/api/settings/hints-reset');
  expect(reset.ok()).toBe(true);
  // hints-reset clears every hint, including the ones login() marked seen
  // to keep the onboarding tour out of the way. Restore those so the tour
  // does not cover the retention banner or swallow its click.
  for (const key of ['hint.token.v1', 'hint.inbox-tour.v1']) {
    const seen = await page.context().request.post('/api/settings/hints-seen', {
      data: { key },
    });
    expect(seen.ok()).toBe(true);
  }
}

test.describe('Introductiebericht bewaartermijn', () => {
  test('zet beide termijnen op 90 dagen en blijft daarna weg', async ({ page }) => {
    await login(page);
    await resetRetentionIntroState(page);

    // The banner mounts inside both list pages, not in the app chrome.
    await page.goto('/leeslijst');
    const banner = page.locator('[data-test="retention-intro"]');
    await expect(banner).toBeVisible();

    await page.goto('/nog-te-doen');
    await expect(banner).toBeVisible();
    // The body copy renders as supporting-text in the banner's shadow DOM;
    // toContainText pierces open shadow roots.
    await expect(banner).toContainText('Je berichten staan al in Mattermost');
    await expect(banner).toContainText(
      'Stel daarom in dat Waggle je berichten automatisch opruimt',
    );

    await page.locator('[data-test="retention-enable"]').click();
    await expect(banner).toBeHidden();

    // Confirm via the API, independent of the frontend query cache, that the
    // click actually persisted the settings rather than only hiding the banner.
    const afterResp = await page.context().request.get('/api/settings');
    expect(afterResp.ok()).toBe(true);
    const after = await afterResp.json();
    expect(after.retention_finished_posts_days).toBe(90);
    expect(after.retention_completed_cards_days).toBe(90);

    // Reload: the banner must stay hidden on a fresh page load, not just
    // in the current session's in-memory state.
    await page.reload();
    await expect(banner).toBeHidden();
  });

  test('sluit via "Sluit dit bericht" zonder termijnen aan te zetten', async ({ page }) => {
    await login(page);
    await resetRetentionIntroState(page);

    await page.goto('/nog-te-doen');
    const banner = page.locator('[data-test="retention-intro"]');
    await expect(banner).toBeVisible();

    await page.locator('[data-test="retention-dismiss"]').click();
    await expect(banner).toBeHidden();

    // Dismissing must not enable cleanup: both retention fields stay null.
    const afterResp = await page.context().request.get('/api/settings');
    expect(afterResp.ok()).toBe(true);
    const after = await afterResp.json();
    expect(after.retention_finished_posts_days).toBe(null);
    expect(after.retention_completed_cards_days).toBe(null);

    // The dismissal is persistent, not just this session's in-memory state.
    await page.reload();
    await expect(banner).toBeHidden();
  });
});
