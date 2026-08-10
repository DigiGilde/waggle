// Regression for #150: long root + replies must stay readable - whole
// thread scrolls as one, nothing pinned, replies reachable. The e2e env has
// no Mattermost account, so /api/mm/thread is stubbed (same approach as
// mention-autocomplete.spec.ts).
import { expect, test } from './fixtures/stack';
import { findCardIdBySourceId, login } from './fixtures/login';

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
            team_name: 'team1',
            permalink: 'https://example.com/team1/pl/' + postId,
            author_id: 'u1',
            author_username: 'longposter',
            author_display_name: 'Lange Poster',
            message: 'Lange thread - open om te lezen.',
            posted_at: now,
            thread_root_id: null,
            reply_count: 2,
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

  const dbCardId = await findCardIdBySourceId(page.context().request, sourceId);
  await page.goto('/leeslijst');
  const card = page.locator(`nldd-card[data-card-id="${dbCardId}"]`);
  await expect(card).toBeVisible();
  await card.click();

  const dialog = page.locator('nldd-window');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /toon de hele thread/i }).click();

  const scrollRegion = dialog.locator('[aria-label="Thread-berichten"]');
  await expect(scrollRegion).toBeVisible();

  const stickyCount = await scrollRegion.evaluate(
    (root) =>
      Array.from(root.querySelectorAll('*')).filter(
        (el) => getComputedStyle(el).position === 'sticky',
      ).length,
  );
  expect(stickyCount).toBe(0);

  const threadOverflow = await scrollRegion.evaluate((el) => ({
    overflowY: getComputedStyle(el).overflowY,
    overflows: el.scrollHeight > el.clientHeight + 4,
  }));
  expect(threadOverflow.overflowY).toBe('visible');
  expect(threadOverflow.overflows).toBe(false);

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

  const lastReply = scrollRegion.getByText('Tweede reactie in de thread - ook leesbaar.');
  await lastReply.scrollIntoViewIfNeeded();
  await expect(lastReply).toBeVisible();
});
