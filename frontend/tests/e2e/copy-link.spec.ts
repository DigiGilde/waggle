/**
 * "Kopieer link" next to the ways into Mattermost. With the desktop-app
 * preference on, the opened link is `mattermost://` while the copied one must
 * stay a web link.
 */
import type { Page } from '@playwright/test';

import { ensureCardContentStub } from './fixtures/cardContent';
import { findCardIdBySourceId, login } from './fixtures/login';
import { expect, test } from './fixtures/stack';

const LINK = 'https://example.com/t/pl/p1';

async function seedCard(page: Page): Promise<string> {
  const request = page.context().request;
  const sourceId = `e2e-copy-${crypto.randomUUID()}`;
  const past = new Date(Date.now() - 60_000).toISOString();
  const resp = await request.post('/api/me/import', {
    data: {
      mode: 'merge',
      bundle: {
        format_version: 1,
        exported_at: past,
        encrypted: false,
        data: {
          cards: [
            {
              id: crypto.randomUUID(),
              source: 'mattermost',
              source_id: sourceId,
              track: 'todo',
              started_at: past,
              completed_at: null,
              position: 100,
              bubble_up_at: null,
              viewed_at: past,
              source_data: {
                post_id: 'p1',
                channel_id: 'ch1',
                channel_name: 'tc',
                permalink: LINK,
                thread_root_id: null,
              },
              notes: '',
              created_at: past,
              updated_at: past,
            },
          ],
          settings: { sync_interval_seconds: 300, theme: 'system', open_links_in_desktop_app: false },
          outgoing_posts: [],
        },
      },
    },
  });
  expect(resp.ok()).toBe(true);
  (await ensureCardContentStub(page)).set(sourceId, {
    message: 'bericht met link',
    author_display_name: 'Test User',
    channel_display_name: 'tc',
    team_name: 't',
  });
  return findCardIdBySourceId(request, sourceId);
}

async function openInDesktopApp(page: Page, on: boolean): Promise<void> {
  const resp = await page.request.put('/api/settings', { data: { open_links_in_desktop_app: on } });
  expect(resp.ok()).toBe(true);
}

// The specs in one worker share a database.
test.afterEach(async ({ page }) => openInDesktopApp(page, false));

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test('copies a web link from a card and from the open card', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await login(page);
  await openInDesktopApp(page, true);
  const cardId = await seedCard(page);
  await page.goto('/nog-te-doen');
  const card = page.locator(`nldd-card[data-card-id="${cardId}"]`);

  await expect(card.getByRole('link', { name: 'Open in Mattermost' })).toHaveAttribute(
    'href',
    'mattermost://example.com/t/pl/p1',
  );
  await card.getByRole('button', { name: 'Kopieer link' }).click();
  await expect(page.getByText('Link gekopieerd')).toBeVisible();
  expect(await clipboard(page)).toBe(LINK);
  // The click stayed on the button: the card did not open.
  await expect(page.locator('nldd-window')).toHaveCount(0);

  await page.evaluate(() => navigator.clipboard.writeText('iets anders'));
  await card.press('Enter');
  await page.locator('nldd-window').getByRole('button', { name: 'Kopieer link' }).click();
  await expect.poll(() => clipboard(page)).toBe(LINK);
});

test('shows the link, selected, when the browser refuses to copy', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
  });
  await login(page);
  await openInDesktopApp(page, true);
  const cardId = await seedCard(page);
  await page.goto('/nog-te-doen');
  await page.locator(`nldd-card[data-card-id="${cardId}"]`).press('Enter');
  const openCard = page.locator('nldd-window').filter({ hasText: 'bericht met link' });
  await openCard.getByRole('button', { name: 'Kopieer link' }).click();

  const field = page.getByRole('textbox', { name: 'Link naar Mattermost' });
  await expect(field).toHaveValue(LINK);
  await expect(field).toBeFocused();
  expect(
    await field.evaluate((el: HTMLInputElement) =>
      el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0)),
  ).toBe(LINK);

  // The card's letter keys leave the card under the dialog alone.
  const dialog = page.locator('nldd-window').filter({ has: page.getByTestId('uncopied-link') });
  await dialog.getByRole('button', { name: 'Sluiten' }).focus();
  await page.keyboard.press('v');
  await field.focus();

  // Escape closes this dialog only, not the card under it.
  await page.keyboard.press('Escape');
  await expect(field).toBeHidden();
  await expect(openCard.getByText('bericht met link')).toBeVisible();
  const stored = await page.request.get(`/api/cards/${cardId}`);
  expect((await stored.json()).completed_at).toBeNull();
});
