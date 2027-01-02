import type { Page } from '@playwright/test';

import { ensureCardContentStub } from './fixtures/cardContent';
import { findCardIdBySourceId, login } from './fixtures/login';
import { messagePage } from './fixtures/page';
import { expect, test } from './fixtures/stack';

async function seedCard(page: Page, message: string, notes: string): Promise<string> {
  const request = page.context().request;
  const sourceId = `e2e-notes-${crypto.randomUUID()}`;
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
                post_id: `post-${sourceId}`,
                channel_id: 'ch1',
                channel_name: 'tc',
                permalink: 'https://example.com/t/pl/p',
                thread_root_id: null,
              },
              notes,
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
    message,
    author_display_name: 'Test User',
    channel_display_name: 'tc',
    team_name: 't',
  });
  return findCardIdBySourceId(request, sourceId);
}

const notesField = (page: Page) => page.getByRole('textbox', { name: 'Notities' });

test.describe('Notes auto-save', () => {
  test('text typed while a save is under way survives its answer', async ({ page }) => {
    await login(page);
    const message = `bericht ${crypto.randomUUID()}`;
    const cardId = await seedCard(page, message, 'begin');

    // Hold the first answer until more has been typed.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let saves = 0;
    await page.route(`**/api/cards/${cardId}/notes`, async (route) => {
      const response = await route.fetch();
      if (++saves === 1) await held;
      await route.fulfill({ response });
    });

    await page.goto('/nog-te-doen');
    await page.getByText(message).first().click();
    const field = notesField(page);
    await expect(field).toContainText('begin');
    await field.click();
    await page.keyboard.press('ControlOrMeta+End');

    const firstAnswer = page.waitForResponse((r) => r.url().endsWith(`${cardId}/notes`));
    await page.keyboard.type(' een');
    await expect.poll(() => saves).toBe(1);
    await page.keyboard.type(' twee');
    release();
    await firstAnswer;
    await page.keyboard.type(' drie');

    await expect
      .poll(async () => (await (await page.request.get(`/api/cards/${cardId}`)).json()).notes)
      .toBe('begin een twee drie');
    await expect(field).toHaveText('begin een twee drie');
  });

  test('a note edited on /notities is still there when the card reopens', async ({ page }) => {
    await login(page);
    const message = `bericht ${crypto.randomUUID()}`;
    const cardId = await seedCard(page, message, 'oud');

    await page.goto('/notities');
    await page.getByText(message).first().click();
    await notesField(page).click();
    await page.keyboard.press('ControlOrMeta+End');
    const saved = page.waitForResponse((r) => r.url().endsWith(`${cardId}/notes`));
    await page.keyboard.type(' en nieuw');
    await saved;

    await page.getByRole('button', { name: 'Notities', exact: true }).click();
    await expect(messagePage(page)).toHaveCount(0);
    await page.getByText(message).first().click();
    await expect(notesField(page)).toHaveText('oud en nieuw');
  });
});
