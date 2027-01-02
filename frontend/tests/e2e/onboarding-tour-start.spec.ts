/**
 * The inbox tour's coach-marks are anchored to live elements, so anything that
 * mounts above them afterwards drags the open bubble down the page (issue #289).
 * The banners App.vue renders above the router view hang off /api/auth/me and
 * /api/accounts, so the tour has to wait for both before it starts.
 *
 * This spec holds /api/accounts back long enough for the old ordering to be
 * unmistakable: before the fix the tour was already running while the banner
 * was still on its way.
 */
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/stack';

import { ensureCardContentStub } from './fixtures/cardContent';
import { login } from './fixtures/login';
import { mainPage, messagePage } from './fixtures/page';

const ACCOUNTS_DELAY_MS = 1500;

async function seedTodoCard(page: Page) {
  const now = new Date().toISOString();
  const tag = process.pid;
  const bundle = {
    format_version: 1,
    exported_at: now,
    encrypted: false,
    data: {
      cards: [
        {
          id: crypto.randomUUID(),
          source: 'mattermost',
          source_id: `e2e-tour-src-${tag}`,
          track: 'todo',
          started_at: now,
          completed_at: null,
          position: 100,
          bubble_up_at: null,
          viewed_at: now,
          source_data: {
            post_id: `e2e-tour-post-${tag}`,
            channel_id: 'ch1',
            channel_name: 'tc',
            permalink: 'https://example.com/t/pl/p',
            thread_root_id: null,
          },
          notes: '',
          created_at: now,
          updated_at: now,
        },
      ],
      settings: { sync_interval_seconds: 300, theme: 'system', open_links_in_desktop_app: false },
    },
  };
  const resp = await page.context().request.post('/api/me/import', {
    data: { mode: 'merge', bundle },
  });
  if (!resp.ok()) {
    throw new Error(`tour seed import failed: ${resp.status()} ${await resp.text()}`);
  }
  const stub = await ensureCardContentStub(page);
  stub.set(`e2e-tour-src-${tag}`, {
    message: 'tour seed',
    author_display_name: 'Tour',
    channel_display_name: 'tc',
    team_name: 't',
  });
}

const OTHER_HINTS = ['hint.token.v1', 'hint.retention.v1'];

async function markSeen(page: Page, keys: string[]) {
  for (const key of keys) {
    const seen = await page.context().request.post('/api/settings/hints-seen', { data: { key } });
    expect(seen.ok()).toBe(true);
  }
}

/**
 * Every worker shares one database and one synthetic user, so a spec that ran
 * before this one has already marked the tour seen via login(). The only reset
 * the API offers clears all hints at once, so put the other two straight back:
 * an un-seen retention hint hands every later spec in this worker an extra
 * banner above the card list.
 */
async function unseeTourOnly(page: Page) {
  const reset = await page.context().request.post('/api/settings/hints-reset');
  expect(reset.ok()).toBe(true);
  await markSeen(page, OTHER_HINTS);
}

test.describe('Onboarding-rondleiding', () => {
  test('start pas als de banners boven de lijst er staan', async ({ page }) => {
    await login(page, { onboarding: true });
    await seedTodoCard(page);
    await unseeTourOnly(page);

    await page.route('**/api/accounts', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, ACCOUNTS_DELAY_MS));
      await route.continue();
    });

    await page.goto('/nog-te-doen');

    // The tour is running exactly while its skip button is up.
    const skip = page.getByRole('button', { name: 'Rondleiding overslaan' });
    await expect(skip).toBeVisible({ timeout: 15_000 });

    // The banner that /api/accounts decides is already settled at that point, so
    // no coach-mark has to move for it. Snapshot its visibility instead of
    // expect(...).toBeVisible(): that one retries for seconds and would happily
    // wait out the very delay this test is about.
    const bannerUp = await page
      .getByText('Je hebt nog geen Mattermost-account verbonden')
      .isVisible();
    expect(bannerUp).toBe(true);

    // Hand the worker's shared user back with the tour seen: a spec that logs in
    // with the default options relies on login() having done that, and a running
    // tour adds a demo card and swallows clicks.
    await markSeen(page, ['hint.inbox-tour.v1']);
  });

  test('heeft de knop om over te slaan midden op de pagina, niet midden op het scherm', async ({ page }) => {
    await login(page, { onboarding: true });
    await seedTodoCard(page);
    await unseeTourOnly(page);
    await page.setViewportSize({ width: 1219, height: 800 });
    await page.goto('/nog-te-doen');

    // Beside the panels, the middle of the screen is where a callout can lie on it.
    const skip = page.getByRole('button', { name: 'Rondleiding overslaan' });
    await expect(skip).toBeVisible({ timeout: 15_000 });
    const button = (await skip.boundingBox())!;
    const pane = (await mainPage(page).boundingBox())!;
    expect(button.x + button.width / 2).toBeCloseTo(pane.x + pane.width / 2, 0);
    expect(button.y + button.height).toBeLessThan(800);

    await skip.click();
    await expect(skip).toHaveCount(0);
    await markSeen(page, ['hint.inbox-tour.v1']);
  });

  test('overleeft een klik naast de coach-mark', async ({ page }) => {
    await login(page, { onboarding: true });
    await seedTodoCard(page);
    await unseeTourOnly(page);
    await page.goto('/nog-te-doen');

    await expect(page.getByRole('button', { name: 'Rondleiding overslaan' })).toBeVisible({
      timeout: 15_000,
    });

    // Step 1 -> 2 -> 3 via the callout's own close button. Playwright pierces the
    // open shadow root, but the host also contains the card controls the callout
    // points at (they are slotted), so scope to the dialog and its dismiss label.
    const closeCallout = page
      .locator('nldd-just-in-time-education[active] [role="dialog"] button[aria-label="Verberg"]')
      .first();
    await expect(page.locator('nldd-just-in-time-education[active]')).toContainText('Categorieën');
    await closeCallout.click();
    await expect(page.locator('nldd-just-in-time-education[active]')).toContainText(
      'Snelle acties',
    );
    await closeCallout.click();
    await expect(page.locator('nldd-just-in-time-education[active]')).toContainText(
      'Open het gesprek',
    );

    // A click beside the callout, on empty page chrome. Real mouse coordinates, not
    // locator.click() - a synthetic click takes another path through NLDD.
    await page.mouse.click(5, 5);
    await page.waitForTimeout(500);

    // Same step, still running, and no message opened.
    await expect(page.locator('nldd-just-in-time-education[active]')).toContainText(
      'Open het gesprek',
    );
    await expect(page.getByRole('button', { name: 'Rondleiding overslaan' })).toBeVisible();
    expect(await messagePage(page).count()).toBe(0);

    // The callout's own control still moves the tour on, into the message.
    await closeCallout.click();
    await expect(messagePage(page)).toBeVisible();
    await expect(page.locator('nldd-just-in-time-education[active]')).toContainText(
      'Het gesprek eromheen',
    );

    // And nothing covers it, which a locator would not notice.
    const topAtCentre = await page.evaluate(() => {
      const host = [...document.querySelectorAll('nldd-just-in-time-education')].find((j) =>
        j.hasAttribute('active'),
      );
      const callout = host?.shadowRoot?.querySelector('[role="dialog"], [role="region"]');
      if (!callout) return 'no callout';
      const r = callout.getBoundingClientRect();
      const el = document.elementFromPoint(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2));
      return el ? el.tagName.toLowerCase() : 'nothing';
    });
    expect(topAtCentre).toBe('nldd-just-in-time-education');

    // Back in the list the tour waits at its step there, and does not open the
    // message again.
    await page.getByRole('button', { name: 'Categorieën tonen' }).click();
    await page.getByRole('link', { name: /^Doe nu/ }).click();
    await expect(messagePage(page)).toHaveCount(0);
    await page.waitForTimeout(500);
    await expect(page.locator('nldd-just-in-time-education[active]')).toContainText('Open het gesprek');
    expect(await messagePage(page).count()).toBe(0);

    await markSeen(page, ['hint.inbox-tour.v1']);
  });

  test('laat de stap staan terwijl je een popover gebruikt', async ({ page }) => {
    await login(page, { onboarding: true });
    await seedTodoCard(page);
    await unseeTourOnly(page);
    await page.goto('/nog-te-doen');

    const step = page.locator('nldd-just-in-time-education[active]');
    await expect(step).toContainText('Categorieën', { timeout: 15_000 });

    const card = page.locator('[data-card-id]').filter({ hasText: 'tour seed' }).first();
    await card.hover();
    const box = await card.getByRole('button', { name: 'Bubble up' }).boundingBox();
    if (!box) throw new Error('no bubble-up button on the seeded card');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const picker = page.getByRole('dialog', { name: 'Plannen', exact: true });
    await expect(picker).toBeVisible();

    // The click lands beside the step, which stays, below the popover and without
    // pulling focus out of it.
    await page.waitForTimeout(500);
    await expect(step).toContainText('Categorieën');
    expect(await picker.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await expect
      .poll(() =>
        picker.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return !!top && el.contains(top);
        }),
      )
      .toBe(true);

    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await expect(step).toContainText('Categorieën');

    await markSeen(page, ['hint.inbox-tour.v1']);
  });
});
