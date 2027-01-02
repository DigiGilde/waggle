/**
 * A saved post opens the channel around it, and paging back loads the messages
 * above it. The thread arrives folded behind one row, which opens it in place.
 * A post with a thread also offers that thread on its own, and one of the two
 * panels is open at a time. The MM calls are stubbed at the network boundary:
 * the e2e stack has no Mattermost account.
 */
import type { Locator, Page } from '@playwright/test';

import { stubCardContent } from './fixtures/cardContent';
import { findCardIdBySourceId, login } from './fixtures/login';
import { messagePage } from './fixtures/page';
import { expect, test } from './fixtures/stack';

const sourceId = 'e2e-src-context-' + process.pid;
const postId = 'e2e-post-context-' + process.pid;
const threadedSourceId = 'e2e-src-context-threaded-' + process.pid;
const threadedPostId = 'e2e-post-context-threaded-' + process.pid;

function message(over: Record<string, unknown>) {
  return {
    post_id: 'p-x',
    author_id: 'u-1',
    author_username: 'noor',
    author_display_name: 'Noor Visser',
    message: '',
    posted_at: '2026-07-14T08:00:00+00:00',
    is_root: false,
    is_saved: false,
    reply_count: 0,
    attachments: [],
    reactions: [],
    ...over,
  };
}

test('een bericht zonder thread toont de omringende berichten en laadt eerdere berichten', async ({
  page,
}) => {
  let call = 0;
  await page.route('**/api/mm/context/**', async (route) => {
    call += 1;
    const first = call === 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        messages: first
          ? [
              message({
                post_id: postId,
                author_username: 'sam',
                author_display_name: 'Sam Bakker',
                message: 'akkoord, dan doen we het zo',
                posted_at: '2026-07-14T08:06:00+00:00',
                is_saved: true,
              }),
            ]
          : [
              message({
                post_id: 'p-b1',
                message: 'zal ik de tokens intrekken?',
                posted_at: '2026-07-14T08:03:00+00:00',
              }),
            ],
        saved_post_id: postId,
        has_more_before: first,
        has_more_after: false,
        oldest_post_id: first ? postId : 'p-b1',
        newest_post_id: postId,
        current_user: {
          user_id: 'u-me',
          display_name: 'Ik',
          username: 'me',
          avatar_version: 0,
          mine: true,
        },
      }),
    });
  });

  await login(page);

  const now = new Date().toISOString();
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
            channel_name: 'ontwikkeling',
            permalink: 'https://example.com/team1/pl/' + postId,
            thread_root_id: null,
            // No thread: this is what makes the context toggle appear.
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
  await stubCardContent(page, {
    [sourceId]: {
      message: 'akkoord, dan doen we het zo',
      author_display_name: 'Sam Bakker',
      author_username: 'sam',
      author_id: 'u-2',
      channel_display_name: 'ontwikkeling',
      team_name: 'team1',
      reply_count: 0,
    },
  });

  const imp = await page.context().request.post('/api/me/import', {
    data: { mode: 'merge', bundle },
  });
  if (!imp.ok()) throw new Error(`seed import failed: ${imp.status()} ${await imp.text()}`);

  const dbCardId = await findCardIdBySourceId(page.context().request, sourceId);
  await page.goto('/leeslijst');
  const card = page.locator(`nldd-card[data-card-id="${dbCardId}"]`);
  await expect(card).toBeVisible();
  await card.click();

  const opened = messagePage(page);
  await expect(opened).toBeVisible();
  // No thread on this card, so there is no thread to offer.
  await expect(opened.getByRole('button', { name: /toon de thread/i })).toHaveCount(0);

  await opened.getByRole('button', { name: /toon eerdere en latere berichten/i }).click();
  const region = opened.locator('[aria-label="Berichten rond het bewaarde bericht"]');
  await expect(region).toBeVisible();
  await expect(region.getByText('akkoord, dan doen we het zo')).toBeVisible();
  // Nothing to fold, so no collapse row and no group rule around the message.
  await expect(region.locator('ol > li:has(> ol)')).toHaveCount(0);

  await opened.getByRole('button', { name: /toon eerdere berichten/i }).click();
  await expect(region.getByText('zal ik de tokens intrekken?')).toBeVisible();
});

/** A window long enough that centring the saved post is a real scroll. */
function bigWindow(savedAt: number, count: number) {
  return Array.from({ length: count }, (_, i) =>
    message({
      post_id: i === savedAt ? threadedPostId : `p-ctx-${i}`,
      message: `kanaalbericht ${i}`,
      posted_at: new Date(Date.UTC(2026, 6, 14, 8, i)).toISOString(),
      is_saved: i === savedAt,
    }),
  );
}

/**
 * scrollIntoView on the saved message scrolls every scrollable ancestor, and
 * overflow:hidden only stops the *user*: it can move what holds the page, with
 * nothing able to scroll that back. Counting the calls tests that mechanism
 * directly. The place of the page itself only shows it once that overflows.
 */
async function watchScrollIntoView(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __sivCalls: string[] };
    w.__sivCalls = [];
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, ...args: unknown[]) {
      if (this.hasAttribute('data-saved')) w.__sivCalls.push('saved-message');
      return (orig as (...a: unknown[]) => void).apply(this, args);
    } as typeof Element.prototype.scrollIntoView;
  });
}

function scrollIntoViewCalls(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __sivCalls: string[] }).__sivCalls);
}

/** Where the page sits in the window. Only its content may move. */
async function place(opened: Locator) {
  return opened.evaluate((host: HTMLElement) => ({
    windowScrollTop: window.scrollY,
    pageTop: Math.round(host.getBoundingClientRect().top),
  }));
}

/**
 * The thread block: one tinted surface behind the whole group, so "one unit" is
 * a claim about the box - every row sits inside it, on its ground, with no rule
 * down its side.
 */
async function block(group: Locator) {
  return group.evaluate((el: HTMLElement) => {
    const style = getComputedStyle(el);
    const panel = el.closest('[role="group"]') as HTMLElement;
    const rows = [...el.querySelectorAll(':scope > ol > li')] as HTMLElement[];
    const box = el.getBoundingClientRect();
    const first = rows[0].getBoundingClientRect();
    const last = rows[rows.length - 1].getBoundingClientRect();
    return {
      borderLeftWidth: style.borderLeftWidth,
      // The rows are transparent so the block's own ground is what shows.
      rowBackground: getComputedStyle(rows[0]).backgroundColor,
      darkerThanPanel: style.backgroundColor !== getComputedStyle(panel).backgroundColor,
      insetTop: Math.round(first.top - box.top),
      insetBottom: Math.round(box.bottom - last.bottom),
      insetLeft: Math.round(first.left - box.left),
    };
  });
}

/**
 * Where the saved message sits in what shows of the page, below its bar.
 * Centred means its middle is at half that height.
 */
async function savedPlacement(opened: Locator) {
  return opened.evaluate((host: HTMLElement) => {
    const anchor = host.querySelector('li[data-saved="true"]') as HTMLElement;
    const a = anchor.getBoundingClientRect();
    const top = host.querySelector(':scope > [slot="header"]')!.getBoundingClientRect().bottom;
    return {
      offCentre: Math.round(Math.abs((a.top + a.bottom - top - window.innerHeight) / 2)),
      fullyVisible: a.top >= top && a.bottom <= window.innerHeight,
    };
  });
}

test('een bericht met thread toont de thread genest in het kanaal, en één paneel tegelijk', async ({
  page,
}) => {
  await watchScrollIntoView(page);
  await page.route('**/api/mm/context/**', (route) =>
    route.fulfill({
      json: {
        messages: bigWindow(10, 21),
        saved_post_id: threadedPostId,
        has_more_before: false,
        has_more_after: false,
        oldest_post_id: 'p-ctx-0',
        newest_post_id: 'p-ctx-20',
        current_user: {
          user_id: 'u-me',
          display_name: 'Ik',
          username: 'me',
          avatar_version: 0,
          mine: true,
        },
      },
    }),
  );
  await page.route('**/api/mm/thread/*', (route) =>
    route.fulfill({
      json: {
        root_post_id: threadedPostId,
        saved_post_id: threadedPostId,
        messages: [
          message({
            post_id: threadedPostId,
            message: 'de vraag zelf',
            is_root: true,
            is_saved: true,
          }),
          message({ post_id: 'p-r1', message: 'eerste antwoord' }),
          message({ post_id: 'p-r2', message: 'tweede antwoord' }),
        ],
      },
    }),
  );

  await login(page);

  const now = new Date().toISOString();
  const bundle = {
    format_version: 1,
    exported_at: now,
    encrypted: false,
    data: {
      cards: [
        {
          id: crypto.randomUUID(),
          source: 'mattermost',
          source_id: threadedSourceId,
          track: 'reading_list',
          started_at: null,
          completed_at: null,
          position: 200,
          bubble_up_at: null,
          viewed_at: null,
          source_data: {
            post_id: threadedPostId,
            channel_id: 'ch1',
            channel_name: 'ontwikkeling',
            permalink: 'https://example.com/team1/pl/' + threadedPostId,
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
  await stubCardContent(page, {
    [threadedSourceId]: {
      message: 'de vraag zelf',
      author_display_name: 'Sam Bakker',
      author_username: 'sam',
      author_id: 'u-2',
      channel_display_name: 'ontwikkeling',
      team_name: 'team1',
      reply_count: 2,
    },
  });

  const imp = await page.context().request.post('/api/me/import', {
    data: { mode: 'merge', bundle },
  });
  if (!imp.ok()) throw new Error(`seed import failed: ${imp.status()} ${await imp.text()}`);

  const dbCardId = await findCardIdBySourceId(page.context().request, threadedSourceId);
  await page.goto('/leeslijst');
  const card = page.locator(`nldd-card[data-card-id="${dbCardId}"]`);
  await expect(card).toBeVisible();
  await card.click();

  const opened = messagePage(page);
  await expect(opened).toBeVisible();

  const before = await place(opened);

  // Both readings are offered, and neither promises the other's messages.
  const contextBtn = opened.getByRole('button', { name: /toon eerdere en latere berichten/i });
  const threadBtn = opened.getByRole('button', { name: /toon de thread/i });
  await expect(contextBtn).toBeVisible();
  await expect(threadBtn).toBeVisible();

  const contextRegion = opened.locator('[aria-label="Berichten rond het bewaarde bericht"]');
  const threadRegion = opened.locator('[aria-label="Thread-berichten"]');

  await contextBtn.click();
  await expect(threadRegion).toHaveCount(0);
  await expect(contextRegion).toBeVisible();
  await expect(contextRegion.locator('li[data-saved="true"]')).toBeVisible();
  expect(await scrollIntoViewCalls(page)).toEqual([]);
  expect(await place(opened)).toEqual(before);

  // The whole point of the window: the message you clicked is what you land on.
  // Measured before anything is expanded - a click of ours scrolls the panel to
  // the button it activates, which is a Playwright move, not the app's.
  const placed = await savedPlacement(opened);
  expect(placed.fullyVisible).toBe(true);
  expect(placed.offCentre).toBeLessThanOrEqual(4);

  // The thread sits in the window as one group, folded down to the saved
  // message; the channel reads on around it.
  const group = contextRegion.locator('ol > li:has(> ol)');
  const groupRows = group.locator('> ol > li');
  const foldRow = group.getByRole('button', { name: /antwoorden/ });
  await expect(groupRows).toHaveCount(2);
  await expect(groupRows.nth(0)).toHaveAttribute('data-saved', 'true');
  await expect(groupRows.nth(0)).toContainText('de vraag zelf');
  await expect(foldRow).toHaveText(/2 antwoorden/);
  await expect(foldRow).toBeVisible();
  await expect(contextRegion.getByText('eerste antwoord')).toHaveCount(0);

  const around = await contextRegion.locator('> nldd-container > ol > li').evaluateAll((items) =>
    items.map((li) => ({
      group: li.querySelector(':scope > ol') !== null,
      text: (li.textContent ?? '').replace(/\s+/g, ' ').trim(),
    })),
  );
  const at = around.findIndex((r) => r.group);
  expect(around[at - 1].text).toContain('kanaalbericht 9');
  expect(around[at + 1].text).toContain('kanaalbericht 11');

  // One block for the whole group: every row inside the block's padding, on its
  // ground, and no border down the side.
  expect(await block(group)).toEqual({
    borderLeftWidth: '0px',
    rowBackground: 'rgba(0, 0, 0, 0)',
    darkerThanPanel: true,
    insetTop: 8,
    insetBottom: 8,
    insetLeft: 8,
  });

  // Opening the fold nests the replies under their root, in place.
  await foldRow.click();
  await expect(groupRows).toHaveCount(4);
  await expect(foldRow).toHaveAttribute('aria-expanded', 'true');
  const unfolded = await groupRows.evaluateAll((items) =>
    items.map((li) => ({
      indented: (li as HTMLElement).dataset.indented === 'true',
      text: (li.textContent ?? '').replace(/\s+/g, ' ').trim(),
    })),
  );
  expect(unfolded[0]).toEqual({ indented: false, text: expect.stringContaining('de vraag zelf') });
  expect(unfolded[1]).toEqual({ indented: true, text: expect.stringContaining('eerste antwoord') });
  expect(unfolded[2]).toEqual({ indented: true, text: expect.stringContaining('tweede antwoord') });
  await expect(groupRows.nth(3).getByRole('button', { name: /2 antwoorden/ })).toBeVisible();
  // The block grew with the group instead of breaking into one box per row.
  expect(await block(group)).toEqual({
    borderLeftWidth: '0px',
    rowBackground: 'rgba(0, 0, 0, 0)',
    darkerThanPanel: true,
    insetTop: 8,
    insetBottom: 8,
    insetLeft: 8,
  });

  // And folding it back leaves the minimal shape again.
  await foldRow.click();
  await expect(groupRows).toHaveCount(2);
  await expect(contextRegion.getByText('eerste antwoord')).toHaveCount(0);

  // Opening the thread closes the window and shows strictly less: the thread's
  // own rows, no channel around them. The buttons stay put.
  await threadBtn.click();
  await expect(threadRegion).toBeVisible();
  await expect(contextRegion).toHaveCount(0);
  await expect(contextBtn).toBeVisible();
  await expect(threadRegion.locator('li[data-saved="true"]')).toBeVisible();

  // The thread panel folds nothing: it is the thread.
  await expect(threadRegion.getByRole('button', { name: /antwoorden/ })).toHaveCount(0);
  const threadRows = await threadRegion.locator('li[data-post-id]').evaluateAll((items) =>
    items.map((li) => (li.textContent ?? '').replace(/\s+/g, ' ').trim()),
  );
  expect(threadRows).toHaveLength(3);
  expect(threadRows[0]).toContain('de vraag zelf');
  expect(threadRows[1]).toContain('eerste antwoord');
  expect(threadRows[2]).toContain('tweede antwoord');
  expect(threadRows.join(' ')).not.toContain('kanaalbericht');
  expect(await scrollIntoViewCalls(page)).toEqual([]);
  expect(await place(opened)).toEqual(before);

  // Closing the thread leaves the message on its own, and the window reopens
  // onto the saved message just as it did the first time.
  await opened.getByRole('button', { name: /verberg de thread/i }).click();
  await expect(threadRegion).toHaveCount(0);
  await expect(opened.getByText('de vraag zelf')).toBeVisible();

  await contextBtn.click();
  await expect(contextRegion.locator('li[data-saved="true"]')).toBeVisible();
  expect(await scrollIntoViewCalls(page)).toEqual([]);
  expect(await place(opened)).toEqual(before);
});
