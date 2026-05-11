/**
 * Test 3: A plain (unencrypted) export includes outgoing_posts.
 *
 * We seed a draft via the UI (navigate to a card that was imported in a
 * prior step, open it, type something - but that requires a connected MM
 * account). Instead we seed the draft via the REST API (PUT /api/cards/:id/draft)
 * after importing a card, then export and verify the draft appears.
 *
 * Seeding approach: API-first (PUT draft after importing a card bundle).
 * The Playwright request fixture reuses the session cookie from the page.
 */
import { expect, test } from '@playwright/test';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { findCardIdBySourceId, login } from './fixtures/login';

test('plain export contains outgoing_posts array with seeded draft', async ({
  page,
}) => {
  await login(page);

  // Step 1: import a card so we have something to attach a draft to.
  // The bundle id is only used to wire outgoing-post FKs inside the bundle;
  // the actual DB Card.id is generated fresh by the import-service so we
  // look it up by source_id after the import.
  const bundleCardId = 'e2e-card-draft-' + process.pid;
  const sourceId = 'e2e-draft-src-' + process.pid;
  const pastDate = new Date(Date.now() - 60_000).toISOString();

  const bundle = {
    format_version: 1,
    exported_at: new Date().toISOString(),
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
          position: 200,
          bubble_up_at: null,
          viewed_at: null,
          source_data: {
            post_id: 'e2e-draft-post-' + process.pid,
            channel_id: 'ch2',
            channel_name: 'general',
            team_name: 'team1',
            permalink: 'https://example.com/team1/pl/post2',
            author_id: 'u1',
            author_username: 'testuser',
            author_display_name: 'Test User',
            message: 'card for draft test',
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
      outgoing_posts: [],
    },
  };

  // Import the card via the UI.
  const tmpFile = path.join(os.tmpdir(), `waggle-e2e-draft-${process.pid}.json`);
  await fs.writeFile(tmpFile, JSON.stringify(bundle));

  try {
    await page.goto('/instellingen');
    await page.getByRole('heading', { name: 'Mijn data' }).scrollIntoViewIfNeeded();

    const fileInput = page.getByLabel(/bestand selecteren/i);
    await fileInput.setInputFiles(tmpFile);

    const mergeRadio = page.getByRole('radio', { name: /samenvoegen/i });
    await mergeRadio.check();

    // Step 1 -> Step 2 (preview). The wizard renders the "Importeer" button
    // on the same preview step, so we go directly to Importeer after this.
    await page.getByRole('button', { name: /start import/i }).first().click();
    await expect(page.getByRole('status').filter({ hasText: /voorvertoning geladen/i })).toBeVisible({
      timeout: 10_000,
    });

    const importBtn = page.getByRole('button', { name: /importeer/i });
    await importBtn.click();
    // Done-step shows "Import voltooid" status banner.
    await expect(page.getByRole('status').filter({ hasText: /import voltooid/i })).toBeVisible({
      timeout: 10_000,
    });
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }

  // Step 2: seed a draft via the API using the session cookie from the page.
  // Use page.context().request to share the browser session cookie.
  const dbCardId = await findCardIdBySourceId(page.context().request, sourceId);
  const draftContent = 'E2E draft content for export test ' + process.pid;
  const draftResp = await page.context().request.put(`/api/cards/${dbCardId}/draft`, {
    data: { content: draftContent, file_refs: [] },
  });
  expect(draftResp.ok()).toBe(true);

  // Step 3: trigger a plain export via API and inspect the result.
  const exportResp = await page.context().request.post('/api/me/export', {
    data: { encrypt: false },
  });
  expect(exportResp.ok()).toBe(true);
  const exportBody = await exportResp.json() as {
    bundle: {
      data: {
        outgoing_posts: Array<{
          id: string;
          card_id: string;
          state: string;
          content: string;
        }>;
      };
    };
  };

  const outgoingPosts = exportBody.bundle?.data?.outgoing_posts;
  expect(Array.isArray(outgoingPosts)).toBe(true);

  // The seeded draft must appear in the export.
  const draft = outgoingPosts.find((p) => p.card_id === dbCardId && p.state === 'draft');
  expect(draft).toBeDefined();
  expect(draft?.content).toBe(draftContent);
});
