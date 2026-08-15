// Regression for #150: a long saved message plus its replies must stay readable
// - the message list scrolls as one, nothing pinned, replies reachable. Checked
// on both panels a card opens, since either can hold the long root. The e2e env
// has no Mattermost account, so /api/mm/thread and /api/mm/context are stubbed
// (same approach as mention-autocomplete.spec.ts).
import type { Locator } from '@playwright/test';

import { expect, test } from './fixtures/stack';
import { stubCardContent } from './fixtures/cardContent';
import { findCardIdBySourceId, login } from './fixtures/login';

/**
 * What #150 pins: nothing inside the panel is sticky, the panel itself does not
 * scroll, and the modal body that does is a readable height.
 */
async function expectScrollNotTrapped(dialog: Locator, region: Locator): Promise<void> {
  await expect(region).toBeVisible();

  const stickyCount = await region.evaluate(
    (root) =>
      Array.from(root.querySelectorAll('*')).filter(
        (el) => getComputedStyle(el).position === 'sticky',
      ).length,
  );
  expect(stickyCount).toBe(0);

  const regionOverflow = await region.evaluate((el) => ({
    overflowY: getComputedStyle(el).overflowY,
    overflows: el.scrollHeight > el.clientHeight + 4,
  }));
  expect(regionOverflow.overflowY).toBe('visible');
  expect(regionOverflow.overflows).toBe(false);

  const bodyMetrics = await dialog.evaluate((root) => {
    const scroller = Array.from(root.querySelectorAll<HTMLElement>('*')).find(
      (el) =>
        el.scrollHeight > el.clientHeight + 4 &&
        /(auto|scroll)/.test(getComputedStyle(el).overflowY),
    );
    return scroller
      ? { clientHeight: scroller.clientHeight, vh: window.innerHeight }
      : null;
  });
  expect(bodyMetrics).not.toBeNull();
  expect(bodyMetrics!.clientHeight).toBeGreaterThan(bodyMetrics!.vh * 0.55);
}

test('long root message keeps the thread scrollable and readable', async ({ page }) => {
  await login(page);

  const sourceId = 'e2e-src-longthread-' + process.pid;
  const postId = 'e2e-post-longthread-' + process.pid;
  const now = new Date().toISOString();
  const longRoot = Array.from(
    { length: 80 },
    (_, i) => `Alinea ${i + 1}: dit is een heel lang hoofdbericht dat de hele modal zou vullen.`,
  ).join('\n\n');

  await page.route('**/api/mm/thread/*', (route) =>
    route.fulfill({
      json: {
        root_post_id: postId,
        saved_post_id: postId,
        current_user: {
          user_id: 'u9',
          username: 'e2e',
          display_name: 'E2E Gebruiker',
          avatar_version: 0,
          mine: true,
        },
        messages: [
          {
            post_id: postId,
            author_id: 'u1',
            author_username: 'longposter',
            author_display_name: 'Lange Poster',
            author_avatar_version: 0,
            message: longRoot,
            posted_at: now,
            is_root: true,
            is_saved: true,
            attachments: [],
            reactions: [],
          },
          {
            post_id: postId + '-r1',
            author_id: 'u2',
            author_username: 'reageerder',
            author_display_name: 'Reageerder Een',
            author_avatar_version: 0,
            message: 'Eerste reactie in de thread - moet leesbaar zijn.',
            posted_at: new Date(Date.now() + 60_000).toISOString(),
            is_root: false,
            is_saved: false,
            attachments: [],
            reactions: [],
          },
          {
            post_id: postId + '-r2',
            author_id: 'u3',
            author_username: 'reageerder2',
            author_display_name: 'Reageerder Twee',
            author_avatar_version: 0,
            message: 'Tweede reactie in de thread - ook leesbaar.',
            posted_at: new Date(Date.now() + 120_000).toISOString(),
            is_root: false,
            is_saved: false,
            attachments: [],
            reactions: [],
          },
        ],
      },
    }),
  );
  // The card modal opens the channel window, which nests the thread above.
  await page.route('**/api/mm/context/**', (route) =>
    route.fulfill({
      json: {
        messages: [
          {
            post_id: postId + '-before',
            author_id: 'u4',
            author_username: 'kanaalgenoot',
            author_display_name: 'Kanaal Genoot',
            author_avatar_version: 0,
            message: 'Een kanaalbericht van vlak ervoor.',
            posted_at: new Date(Date.now() - 60_000).toISOString(),
            is_root: true,
            is_saved: false,
            attachments: [],
            reactions: [],
          },
          {
            post_id: postId,
            author_id: 'u1',
            author_username: 'longposter',
            author_display_name: 'Lange Poster',
            author_avatar_version: 0,
            message: longRoot,
            posted_at: now,
            is_root: true,
            is_saved: true,
            attachments: [],
            reactions: [],
          },
        ],
        saved_post_id: postId,
        has_more_before: false,
        has_more_after: false,
        oldest_post_id: postId + '-before',
        newest_post_id: postId,
        current_user: {
          user_id: 'u9',
          username: 'e2e',
          display_name: 'E2E Gebruiker',
          avatar_version: 0,
          mine: true,
        },
      },
    }),
  );
  await page.route('**/api/mm/avatar/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from([]) }),
  );

  const bundle = {
    format_version: 1,
    exported_at: now,
    encrypted: false,
    data: {
      cards: [
        {
          id: crypto.randomUUID(),
          source: 'mattermost',
          source_id: sourceId,
          track: 'reading_list',
          started_at: null,
          completed_at: null,
          position: 100,
          bubble_up_at: null,
          viewed_at: null,
          source_data: {
            post_id: postId,
            channel_id: 'ch1',
            channel_name: 'town-square',
            permalink: 'https://example.com/team1/pl/' + postId,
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
  const imp = await page.context().request.post('/api/me/import', {
    data: { mode: 'merge', bundle },
  });
  if (!imp.ok()) throw new Error(`seed import failed: ${imp.status()} ${await imp.text()}`);

  // reply_count drives the thread toggle this test opens.
  await stubCardContent(page, {
    [sourceId]: {
      message: 'Lange thread - open om te lezen.',
      author_display_name: 'Lange Poster',
      channel_display_name: 'ontwikkeling',
      team_name: 'team1',
      reply_count: 2,
    },
  });

  const dbCardId = await findCardIdBySourceId(page.context().request, sourceId);
  await page.goto('/leeslijst');
  const card = page.locator(`nldd-card[data-card-id="${dbCardId}"]`);
  await expect(card).toBeVisible();
  await card.click();

  const dialog = page.locator('nldd-window');
  await expect(dialog).toBeVisible();

  const threadRegion = dialog.locator('[aria-label="Thread-berichten"]');
  const contextRegion = dialog.locator('[aria-label="Berichten rond het bewaarde bericht"]');

  await dialog.getByRole('button', { name: /toon de thread/i }).click();
  await expectScrollNotTrapped(dialog, threadRegion);

  const lastReply = threadRegion.getByText('Tweede reactie in de thread - ook leesbaar.');
  await lastReply.scrollIntoViewIfNeeded();
  await expect(lastReply).toBeVisible();

  // The channel window holds the same long root, and must not trap it either.
  // Opening it closes the thread panel; the replies arrive folded.
  await dialog.getByRole('button', { name: /toon eerdere en latere berichten/i }).click();
  await expect(threadRegion).toHaveCount(0);
  await expectScrollNotTrapped(dialog, contextRegion);
  await contextRegion.getByRole('button', { name: /2 antwoorden/ }).click();

  const nestedReply = contextRegion.getByText('Tweede reactie in de thread - ook leesbaar.');
  await nestedReply.scrollIntoViewIfNeeded();
  await expect(nestedReply).toBeVisible();
});
