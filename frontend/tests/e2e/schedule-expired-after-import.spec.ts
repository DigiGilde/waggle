/**
 * Test 2: A scheduled outgoing post whose scheduled_at is in the past at
 * import time is converted to state="failed" with
 * cancellation_reason="schedule_expired_during_import".
 *
 * The UI surfaces failed posts in the "Verzendproblemen" region (aria-label
 * "Verzendproblemen") on the Leeslijst and Focus pages.
 * We assert via the API (GET /api/scheduled-posts?state=failed) because the
 * test DB starts empty and the failed post would only appear in the UI once
 * the associated card is on a page that renders ProblemsSection. Using the
 * API avoids needing a connected MM account (which the test fixture doesn't
 * provide).
 */
import { expect, test } from '@playwright/test';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { findCardIdBySourceId, login } from './fixtures/login';

test('schedule-expired post becomes failed after import and API confirms cancellation_reason', async ({
  page,
}) => {
  await login(page);

  // Build a bundle with one card and one outgoing post scheduled 24 h ago.
  // Bundle ids are placeholders for FK-resolution inside the bundle; the
  // import-service generates fresh UUIDs for both Card.id and OutgoingPost.id
  // so we look up by source_id (card) and content-match (post) afterwards.
  const bundleCardId = 'e2e-card-sched-' + process.pid;
  const bundlePostId = 'e2e-post-sched-' + process.pid;
  const sourceId = 'e2e-src-' + process.pid;
  const postContent = 'Scheduled reply that is now overdue ' + process.pid;
  const pastDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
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
          track: 'inbox',
          started_at: pastDate,
          completed_at: null,
          position: 100,
          bubble_up_at: null,
          viewed_at: null,
          source_data: {
            post_id: 'e2e-post-' + process.pid,
            channel_id: 'ch1',
            channel_name: 'town-square',
            team_name: 'team1',
            permalink: 'https://example.com/team1/pl/post1',
            author_id: 'u1',
            author_username: 'testuser',
            author_display_name: 'Test User',
            message: 'test message for e2e',
            posted_at: pastDate,
            thread_root_id: null,
          },
          notes: '',
          created_at: pastDate,
          updated_at: pastDate,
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
          content: postContent,
          scheduled_at: pastDate,
          sequence: 0,
          abort_on_thread_change: false,
          mark_card_done_on_send: false,
          created_at: pastDate,
          updated_at: pastDate,
        },
      ],
    },
  };

  const tmpFile = path.join(os.tmpdir(), `waggle-e2e-sched-${process.pid}.json`);
  await fs.writeFile(tmpFile, JSON.stringify(bundle));

  try {
    await page.goto('/instellingen');
    await page.getByRole('heading', { name: 'Mijn data' }).scrollIntoViewIfNeeded();

    // Upload bundle, use merge mode.
    const fileInput = page.getByLabel(/bestand selecteren/i);
    await fileInput.setInputFiles(tmpFile);

    const mergeRadio = page.getByRole('radio', { name: /samenvoegen/i });
    await mergeRadio.check();

    // Step 1 -> Step 2 (preview). The "Importeer" button is on the same
    // preview step, so we trigger it directly after the dry-run.
    await page.getByRole('button', { name: /start import/i }).first().click();
    await expect(page.getByRole('status').filter({ hasText: /voorvertoning geladen/i })).toBeVisible({
      timeout: 10_000,
    });

    const importBtn = page.getByRole('button', { name: /importeer/i });
    await expect(importBtn).toBeVisible();
    await importBtn.click();

    // Done-step shows "Import voltooid" status banner.
    await expect(page.getByRole('status').filter({ hasText: /import voltooid/i })).toBeVisible({
      timeout: 10_000,
    });

    // Verify via API: the scheduled post should now be failed with the
    // expected cancellation reason.
    // Use page.context().request so it shares the session cookie from the
    // browser login above.
    // Card id changed during import (fresh UUID); look it up by source_id
    // and find the failed post on that card.
    const dbCardId = await findCardIdBySourceId(page.context().request, sourceId);
    const resp = await page.context().request.get('/api/scheduled-posts?state=failed');
    expect(resp.ok()).toBe(true);
    const body = (await resp.json()) as {
      items: Array<{
        id: string;
        card_id: string;
        content: string;
        state: string;
        cancellation_reason: string | null;
      }>;
    };
    const imported = body.items.find((p) => p.card_id === dbCardId && p.content === postContent);
    expect(imported).toBeDefined();
    expect(imported?.state).toBe('failed');
    expect(imported?.cancellation_reason).toBe('schedule_expired_during_import');
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
});
