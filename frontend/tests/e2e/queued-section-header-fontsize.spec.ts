/**
 * Regression: the "Wacht op verzending" (QueuedSection) header used a smaller
 * font (`--text-sm`) than every other section header (SortableSection, which
 * inherits the base size). The two must match.
 *
 * Rendered on /leeslijst, which shows both a SortableSection ("Nog te lezen")
 * and the QueuedSection when a future-scheduled outgoing post exists.
 */
import { expect, test } from '@playwright/test';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { login } from './fixtures/login';

test('QueuedSection header font-size matches SortableSection header', async ({ page }) => {
  await login(page);

  const sourceId = 'e2e-src-qfont-' + process.pid;
  const bundleCardId = 'e2e-card-qfont-' + process.pid;
  const bundlePostId = 'e2e-post-qfont-' + process.pid;
  const now = new Date().toISOString();
  const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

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
            post_id: 'e2e-post-qfont-src-' + process.pid,
            channel_id: 'ch1',
            channel_name: 'town-square',
            team_name: 'team1',
            permalink: 'https://example.com/team1/pl/post-qfont',
            author_id: 'u1',
            author_username: 'qfontuser',
            author_display_name: 'QFont Author',
            message: 'Kaart met een geplande reply.',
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
      outgoing_posts: [
        {
          id: bundlePostId,
          card_id: bundleCardId,
          state: 'scheduled',
          content: 'Geplande reply die nog moet verzenden ' + process.pid,
          scheduled_at: future,
          sequence: 0,
          abort_on_thread_change: false,
          mark_card_done_on_send: false,
          created_at: now,
          updated_at: now,
        },
      ],
    },
  };

  const tmpFile = path.join(os.tmpdir(), `waggle-e2e-qfont-${process.pid}.json`);
  await fs.writeFile(tmpFile, JSON.stringify(bundle));

  try {
    await page.goto('/instellingen');
    await page.getByRole('heading', { name: 'Mijn data' }).scrollIntoViewIfNeeded();
    await page.getByLabel(/bestand selecteren/i).setInputFiles(tmpFile);
    await page.getByRole('radio', { name: /samenvoegen/i }).check();
    await page.getByRole('button', { name: /start import/i }).first().click();
    await expect(
      page.getByRole('status').filter({ hasText: /voorvertoning geladen/i }),
    ).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: /importeer/i }).click();
    await expect(
      page.getByRole('status').filter({ hasText: /import voltooid/i }),
    ).toBeVisible({ timeout: 10_000 });

    await page.goto('/leeslijst');

    const queuedToggle = page
      .locator('section[aria-label="Wacht op verzending"] > button')
      .first();
    // Not a direct child: the toggle sits inside the header row, wrapped in the
    // tour's coach-mark anchor.
    const sortableToggle = page
      .locator('section[aria-label="Nog te lezen"] button')
      .first();
    await expect(queuedToggle).toBeVisible();
    await expect(sortableToggle).toBeVisible();

    const queuedFs = await queuedToggle.evaluate(
      (el) => getComputedStyle(el).fontSize,
    );
    const sortableFs = await sortableToggle.evaluate(
      (el) => getComputedStyle(el).fontSize,
    );

    // Parity with the other section headers ...
    expect(queuedFs).toBe(sortableFs);
    // ... and explicitly not the smaller --text-sm (14px) it used before.
    expect(parseFloat(queuedFs)).toBeGreaterThan(14);
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
});
