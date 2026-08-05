/**
 * E2E for the composer link handling + formatting toolbar.
 *
 * Verifies the real surface: typing markdown link syntax `[text](url)` turns
 * into a live link and is SENT as clean markdown (not escaped `\[text\](url)`),
 * the footer formatting toolbar renders, and Ctrl/Cmd+K opens the inline
 * link-bar. The e2e backend has no Mattermost account, so the reply POST is
 * stubbed to capture the outgoing message body.
 */
import { expect, test } from '@playwright/test';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { findCardIdBySourceId, login } from './fixtures/login';

test('typed markdown link is sent as clean markdown; toolbar + Cmd/Ctrl+K work', async ({
  page,
}) => {
  await login(page);

  const sourceId = 'e2e-src-link-' + process.pid;
  const bundleCardId = 'e2e-card-link-' + process.pid;
  const now = new Date().toISOString();

  const bundle = {
    format_version: 1,
    exported_at: now,
    encrypted: false,
    data: {
      cards: [
        {
          id: bundleCardId,
          source: 'mattermost',
          source_id: sourceId,
          track: 'reading_list',
          started_at: null,
          completed_at: null,
          position: 100,
          bubble_up_at: null,
          viewed_at: null,
          source_data: {
            post_id: 'e2e-post-link-' + process.pid,
            channel_id: 'ch1',
            channel_name: 'town-square',
            team_name: 'team1',
            permalink: 'https://example.com/team1/pl/post-link',
            author_id: 'u1',
            author_username: 'poster',
            author_display_name: 'Post Author',
            message: 'Een bericht om op te reageren.',
            posted_at: now,
            thread_root_id: null,
          },
          notes: '',
          created_at: now,
          updated_at: now,
        },
      ],
      settings: {
        sync_interval_seconds: 300,
        theme: 'system',
        open_links_in_desktop_app: false,
      },
    },
  };

  const tmpFile = path.join(os.tmpdir(), `waggle-e2e-link-${process.pid}.json`);
  await fs.writeFile(tmpFile, JSON.stringify(bundle));

  // Capture the outgoing reply body; return a minimal success response.
  let sentMessage: string | null = null;
  await page.route('**/api/cards/*/reply', async (route) => {
    const body = route.request().postDataJSON() as { message: string };
    sentMessage = body.message;
    await route.fulfill({ json: { ok: true } });
  });

  try {
    await page.goto('/instellingen');
    await page.getByRole('heading', { name: 'Mijn data' }).scrollIntoViewIfNeeded();
    const fileInput = page.getByLabel(/bestand selecteren/i);
    await fileInput.setInputFiles(tmpFile);
    await page.getByRole('radio', { name: /samenvoegen/i }).check();
    await page.getByRole('button', { name: /start import/i }).first().click();
    await expect(
      page.getByRole('status').filter({ hasText: /voorvertoning geladen/i }),
    ).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: /importeer/i }).click();
    await expect(
      page.getByRole('status').filter({ hasText: /import voltooid/i }),
    ).toBeVisible({ timeout: 10_000 });

    const dbCardId = await findCardIdBySourceId(page.context().request, sourceId);
    await page.goto('/leeslijst');
    const card = page.locator(`nldd-card[data-card-id="${dbCardId}"]`);
    await expect(card).toBeVisible();
    await card.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    const replyEditor = dialog
      .locator('[contenteditable="true"]')
      .filter({ hasNot: page.locator('blockquote') })
      .last();
    await replyEditor.click();

    // 1. Footer toolbar is present.
    await expect(dialog.locator('[role="toolbar"][aria-label="Opmaak"]')).toBeVisible();
    await expect(dialog.locator('[data-testid="fmt-bold"]')).toBeVisible();

    // 2. Heading dropdown (Paragraaf/Kop 1-6) applies a heading to the line.
    await replyEditor.click();
    await page.keyboard.type('Een kop');
    await dialog.locator('[data-testid="fmt-heading"]').click();
    await page.getByText('Kop 2', { exact: true }).click();
    await expect(replyEditor.locator('h2')).toHaveText('Een kop');
    // Clear it again so the line below starts fresh. Clicking "Kop 2" in the
    // dropdown moved focus out of the editor, so re-focus it before select-all,
    // or Ctrl+A + Backspace act on nothing and the heading text leaks into the
    // next line ("## Een ko[Klik hier]..."). Then wait for the editor to be
    // empty before typing the link.
    await replyEditor.click();
    await page.keyboard.press('ControlOrMeta+KeyA');
    await page.keyboard.press('Backspace');
    await expect(replyEditor.locator('h2')).toHaveCount(0);
    await expect(replyEditor).toHaveText('');

    // (Link-bar scheme-normalisation google.com->https and email->mailto, plus
    // word-at-cursor wrapping, are covered by LinkBar.test.ts /
    // composerCommands.test.ts; they're flaky to drive through real-browser
    // focus here.)

    // 3. Type markdown link syntax -> live link conversion.
    await page.keyboard.type('[Klik hier](https://example.com)');
    const link = replyEditor.locator('a[href="https://example.com"]');
    await expect(link).toHaveText('Klik hier');

    // 4. Clicking the link opens it in a new tab (par-dpia behaviour).
    const popupPromise = page.context().waitForEvent('page');
    await link.click();
    const popup = await popupPromise;
    expect(popup.url()).toContain('example.com');
    await popup.close();

    // 5. Ctrl/Cmd+K opens the inline link-bar; the platform shortcut hint shows.
    await replyEditor.click();
    await page.keyboard.press('ControlOrMeta+KeyK');
    const urlField = dialog.getByLabel('URL');
    await expect(urlField).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(urlField).toBeHidden();

    // 6. Send -> the outgoing message is clean markdown, not escaped.
    await dialog.getByRole('button', { name: 'Verzend' }).click();
    await expect.poll(() => sentMessage, { timeout: 15_000 }).not.toBeNull();
    expect(sentMessage).toBe('[Klik hier](https://example.com)');
    expect(sentMessage).not.toContain('\\[');
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
});
