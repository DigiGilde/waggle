/**
 * The editor is a chunk of its own, fetched after the page. A composer opened
 * before it is there shows that it loads, and passes the focus on; if the chunk
 * does not come, the composer offers to try again.
 */
import type { Page } from '@playwright/test';

import { login } from './fixtures/login';
import { expect, test } from './fixtures/stack';

const EDITOR_CHUNK = '**/assets/WaggleTextEditor-*.js';

async function openComposer(page: Page) {
  await page.route('**/api/accounts', (route) =>
    route.fulfill({
      json: {
        accounts: [
          {
            id: 'acc-e2e',
            provider: 'mattermost',
            connected: true,
            base_url: 'https://mm.example.com',
            label: 'MM',
            status: 'ok',
            status_detail: null,
            username: 'me',
            last_verified_at: null,
          },
        ],
      },
    }),
  );
  // Keep the autosaved concept out of the database this worker shares.
  await page.route('**/api/new-message-draft**', (route) =>
    route.fulfill({ json: { id: 'e2e-nmd', files: [] } }),
  );
  await page.goto('/nog-te-doen');
  await page.keyboard.press('c');
  const dialog = page.locator('nldd-window');
  await expect(dialog).toContainText('Nieuw bericht');
  return {
    dialog,
    loading: dialog.locator('[data-typing-surface]'),
    editor: dialog.locator('waggle-text-editor [contenteditable="true"]'),
  };
}

test('the editor is fetched without anyone opening a composer', async ({ page }) => {
  const chunk = page.waitForResponse(EDITOR_CHUNK);
  await login(page);
  expect((await chunk).ok()).toBe(true);
});

/** Hold the chunk back until the returned function is called. */
async function holdEditor(page: Page): Promise<() => void> {
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(EDITOR_CHUNK, async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

test('the composer waits for the editor, and then has the focus without moving', async ({ page }) => {
  await login(page);
  const release = await holdEditor(page);
  const { dialog, loading, editor } = await openComposer(page);
  // Takes the focus through the composer, as a click on the padding does.
  const box = dialog.locator('.field-box');
  await box.click({ position: { x: 2, y: 2 } });
  await expect(loading).toBeFocused();
  // A letter typed meanwhile is no shortcut: `n` and `?` would act on the page.
  await page.keyboard.type('g?');
  await expect(page.locator('nldd-window[open]')).toHaveCount(1);
  const before = (await box.boundingBox())!.height;

  release();
  await expect(editor).toBeFocused();
  await page.keyboard.type('hallo');
  await expect(editor).toHaveText('hallo');
  expect(Math.abs((await box.boundingBox())!.height - before)).toBeLessThanOrEqual(1);
});

test('the editor leaves focus alone once the user has moved on', async ({ page }) => {
  await login(page);
  const release = await holdEditor(page);
  const { dialog, loading, editor } = await openComposer(page);
  await dialog.locator('.field-box').click({ position: { x: 2, y: 2 } });
  await expect(loading).toBeFocused();
  const target = dialog.locator('input').first();
  await target.focus();

  release();
  await expect(editor).toBeVisible();
  await expect(target).toBeFocused();
});

test('a missing editor chunk reloads nothing, and can be tried again', async ({ page }) => {
  await login(page);
  await page.route(EDITOR_CHUNK, (route) => route.abort());
  const { dialog, loading, editor } = await openComposer(page);
  // A reload would drop this.
  await page.evaluate(() => Object.assign(window, { samePage: true }));
  const retry = loading.locator('nldd-button');
  await expect(retry).toBeVisible();
  await expect(page.locator('nldd-notification')).toHaveCount(0);

  await page.unroute(EDITOR_CHUNK);
  await retry.click();
  await expect(editor).toBeFocused();
  await expect(dialog).toContainText('Nieuw bericht');
  expect(await page.evaluate(() => 'samePage' in window)).toBe(true);
});
