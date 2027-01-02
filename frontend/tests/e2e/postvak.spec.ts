/**
 * E2E for the Postvak (`/`, top-priority unread Mattermost rows) and Meelezen
 * (`/meelezen`, the rest), per channel/thread. The MM calls are stubbed at the
 * network boundary - the e2e stack has no Mattermost account, same convention
 * as channel-context.spec.ts.
 */
import type { Page } from '@playwright/test';

import { login } from './fixtures/login';
import { mainPage, scrollPageBy } from './fixtures/page';
import { expect, test } from './fixtures/stack';

const accountId = 'a1';

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: accountId,
    provider: 'mattermost',
    label: 'Rijksoverheid',
    base_url: 'https://mm.example.com',
    connected: true,
    status: 'ok',
    status_detail: null,
    username: 'sam',
    last_verified_at: new Date().toISOString(),
    ...overrides,
  };
}

async function stubAccounts(page: Page): Promise<void> {
  await page.route('**/api/accounts', (route) =>
    route.fulfill({ json: { accounts: [account()] } }),
  );
}

// 'top' by default: most of these tests exercise generic row behaviour and
// live on the Postvak (`/`) page; the grouping test below overrides priority
// explicitly per row.
function row(overrides: Record<string, unknown> = {}) {
  return {
    channel_id: 'ch-1',
    channel_type: 'O',
    display_name: 'algemeen',
    team_id: 't1',
    team_name: 'rijk',
    unread_count: 3,
    mention_count: 0,
    muted: false,
    threads: [],
    priority: 'top',
    priority_source: 'default',
    participant_ids: [],
    last_activity_at: 1000,
    ...overrides,
  };
}

async function stubUnread(page: Page, rows: ReturnType<typeof row>[]): Promise<void> {
  await page.route('**/api/mm/unread?*', (route) =>
    route.fulfill({ json: { items: rows } }),
  );
}

function message(id: string, minutesAgo: number, overrides: Record<string, unknown> = {}) {
  return {
    post_id: id,
    message: `bericht ${id}`,
    author_id: 'u1',
    author_username: 'sam',
    author_display_name: 'Sam Bakker',
    author_avatar_version: 0,
    posted_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    is_root: true,
    is_saved: false,
    attachments: [],
    reactions: [],
    reply_count: 0,
    ...overrides,
  };
}

function currentUser() {
  return { user_id: 'me', username: 'me', display_name: 'Ik', avatar_version: 0 };
}

test('the Postvak shows only top-priority rows, Meelezen only the rest, both in backend order', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [
    row({
      channel_id: 'a1', display_name: 'a-kanaal', priority: 'top', mention_count: 2, unread_count: 5,
    }),
    row({ channel_id: 'a2', display_name: 'b-kanaal', priority: 'top', unread_count: 1 }),
    row({ channel_id: 'f1', display_name: 'c-kanaal', priority: 'feed', unread_count: 2 }),
  ]);
  await login(page);

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Postvak' })).toBeVisible();
  const postvakIds = await page.locator('li[data-card-id]').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-card-id')),
  );
  // The account id leads: two accounts can hand out the same channel id.
  expect(postvakIds).toEqual(['a1-a1', 'a1-a2']);

  await page.goto('/meelezen');
  await expect(page.getByRole('heading', { level: 1, name: 'Meelezen' })).toBeVisible();
  const meelezenIds = await page.locator('li[data-card-id]').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-card-id')),
  );
  expect(meelezenIds).toEqual(['a1-f1']);
});

test('a channel row weaves its thread replies in, and clears both cursors', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [
    row({
      unread_count: 3,
      threads: [
        { id: 'root-1' },
      ],
    }),
  ]);
  // p1 (read), r1 (thread reply), p2 - so the reply really sits between two
  // channel messages rather than after them.
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 2,
        unread_post_ids: ['p2'],
        messages: [message('p1', 30), message('p2', 5)],
        current_user: currentUser(),
      },
    }),
  );
  await page.route('**/api/mm/unread/threads/root-1/posts*', (route) =>
    route.fulfill({
      json: {
        thread_id: 'root-1',
        channel_id: 'ch-1',
        unread_post_ids: ['r1'],
        messages: [
          message('root-1', 40, { message: 'de oorspronkelijke vraag', is_root: true }),
          message('r1', 15, { message: 'het antwoord', is_root: false }),
        ],
        current_user: currentUser(),
      },
    }),
  );
  let channelRead: { post_id: string } | null = null;
  let readAllCalls = 0;
  let threadRead: { timestamp: number; channel_id: string } | null = null;
  await page.route('**/api/mm/unread/channels/ch-1/read', (route) => {
    channelRead = route.request().postDataJSON();
    return route.fulfill({
      json: { channel_id: 'ch-1', previous_last_viewed_at: 0 },
    });
  });
  await page.route('**/api/mm/unread/channels/ch-1/read-all', (route) => {
    readAllCalls += 1;
    return route.fulfill({ json: { channel_id: 'ch-1', previous_last_viewed_at: 0 } });
  });
  await page.route('**/api/mm/unread/threads/root-1/read', (route) => {
    threadRead = route.request().postDataJSON();
    return route.fulfill({
      json: { previous_last_viewed_at: 0 },
    });
  });

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();

  // One row, one stream: the thread sits in time order between the two channel
  // messages, as one block with its own message above the unread reply.
  await expect(page.getByText('het antwoord')).toBeVisible();
  const order = await page
    .locator('li[data-post-id]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-post-id')));
  expect(order).toEqual(['p1', 'root-1', 'r1', 'p2']);
  await expect(
    page.locator('[data-testid="thread-block"] li[data-post-id="root-1"]'),
  ).toContainText('de oorspronkelijke vraag');
  // No separator and no per-message frame in the channel: read history is on
  // request only, so an unread message is marked for assistive tech and painted
  // like a read one. The one divider is the thread's own "Nieuw" line, above
  // its first unread reply.
  await expect(page.locator('nldd-divider')).toHaveCount(1);
  await expect(page.getByTestId('new-replies')).toContainText('Nieuw');
  await expect(page.locator('li[data-post-id="p2"][data-unread="true"]')).toHaveCount(1);
  const frameOf = (id: string) =>
    page.locator(`li[data-post-id="${id}"]`).evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.borderWidth, s.borderColor, s.outlineWidth, s.boxShadow].join(' | ');
    });
  expect(await frameOf('p2')).toBe(await frameOf('p1'));

  const doneButton = page.getByTestId('done-here');
  await expect
    .poll(() => doneButton.evaluate((el) => (el as unknown as { disabled?: boolean }).disabled))
    .toBe(false);
  await doneButton.click();

  // Both ledgers moved, and neither bounded the other. Every loaded message
  // was on screen and the window is nowhere near full, so the channel has no
  // post left to name and goes through the unbounded endpoint; the thread's
  // cursor is a timestamp of its own reply.
  await expect.poll(() => threadRead).not.toBeNull();
  expect(threadRead!.channel_id).toBe('ch-1');
  expect(threadRead!.timestamp).toBeGreaterThan(0);
  await expect.poll(() => readAllCalls).toBe(1);
  expect(channelRead).toBeNull();
});

/** "Draadje tot hier gelezen", once the replies above it were on screen. */
async function clickThreadDone(page: Page): Promise<void> {
  const button = page.getByTestId('thread-done-here');
  await expect
    .poll(() => button.evaluate((el) => (el as unknown as { disabled?: boolean }).disabled))
    .toBe(false);
  await button.click();
}

test('a thread is marked read on its own, up to the last reply seen', async ({ page }) => {
  await stubAccounts(page);
  let threadRead: { timestamp: number; channel_id: string } | null = null;
  // Read again once the write landed: Mattermost drops the thread from the list.
  await page.route('**/api/mm/unread?*', (route) =>
    route.fulfill({
      json: { items: [row({ unread_count: 1, threads: threadRead ? [] : [{ id: 'root-1' }] })] },
    }),
  );
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p2'],
        messages: [message('p1', 30), message('p2', 5)],
        current_user: currentUser(),
      },
    }),
  );
  const replies = [
    message('r1', 15, { message: 'eerste antwoord', is_root: false }),
    message('r2', 10, { message: 'tweede antwoord', is_root: false }),
  ];
  await page.route('**/api/mm/unread/threads/root-1/posts*', (route) =>
    route.fulfill({
      json: {
        thread_id: 'root-1',
        channel_id: 'ch-1',
        unread_post_ids: threadRead ? [] : ['r1', 'r2'],
        messages: [message('root-1', 40, { message: 'de vraag' }), ...replies],
        current_user: currentUser(),
      },
    }),
  );
  let channelWrites = 0;
  await page.route('**/api/mm/unread/channels/ch-1/read*', (route) => {
    channelWrites += 1;
    return route.fulfill({ json: { channel_id: 'ch-1', previous_last_viewed_at: 0 } });
  });
  await page.route('**/api/mm/unread/threads/root-1/read', (route) => {
    threadRead = route.request().postDataJSON();
    return route.fulfill({ json: { previous_last_viewed_at: 0 } });
  });

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await expect(page.getByTestId('thread-footer-new')).toHaveText('2 nieuw');

  await clickThreadDone(page);

  await expect.poll(() => threadRead).not.toBeNull();
  expect(threadRead!.channel_id).toBe('ch-1');
  expect(threadRead!.timestamp).toBe(Date.parse(replies[1]!.posted_at as string));
  expect(channelWrites).toBe(0);
  // The thread left the row; the channel's own unread message did not.
  await expect(page.getByTestId('thread-block')).toHaveCount(0);
  await expect(page.locator('li[data-post-id="p2"]')).toBeVisible();
  // Where the block was, not the row's header a scroll away.
  await expect(page.locator('li[data-post-id="p2"]')).toBeFocused();
});

test('a reply that arrives after the thread loaded survives marking it read', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row({ unread_count: 1, threads: [{ id: 'root-1' }] })]);
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p2'],
        messages: [message('p1', 30), message('p2', 5)],
        current_user: currentUser(),
      },
    }),
  );
  const loaded = [
    message('root-1', 40, { message: 'de vraag' }),
    message('r1', 15, { message: 'eerste antwoord', is_root: false }),
    message('r2', 10, { message: 'tweede antwoord', is_root: false }),
  ];
  const late = message('r3', 1, { message: 'laat antwoord', is_root: false });
  let threadRead: { timestamp: number } | null = null;
  // r3 is on the server from the start, but only the fetch after the write
  // carries it: it came in after the reader loaded the thread.
  await page.route('**/api/mm/unread/threads/root-1/posts*', (route) =>
    route.fulfill({
      json: threadRead
        ? {
            thread_id: 'root-1',
            channel_id: 'ch-1',
            unread_post_ids: ['r3'],
            messages: [...loaded, late],
            current_user: currentUser(),
          }
        : {
            thread_id: 'root-1',
            channel_id: 'ch-1',
            unread_post_ids: ['r1', 'r2'],
            messages: loaded,
            current_user: currentUser(),
          },
    }),
  );
  await page.route('**/api/mm/unread/threads/root-1/read', (route) => {
    threadRead = route.request().postDataJSON();
    return route.fulfill({ json: { previous_last_viewed_at: 0 } });
  });

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await expect(page.getByTestId('thread-footer-new')).toHaveText('2 nieuw');

  await clickThreadDone(page);

  await expect.poll(() => threadRead).not.toBeNull();
  expect(threadRead!.timestamp).toBe(Date.parse(loaded[2]!.posted_at as string));
  expect(threadRead!.timestamp).toBeLessThan(Date.parse(late.posted_at as string));
  await expect(page.getByTestId('thread-footer-new')).toHaveText('1 nieuw');
  await expect(page.locator('li[data-post-id="r3"][data-unread="true"]')).toBeVisible();
  await expect(page.getByTestId('thread-done-here')).toHaveAttribute(
    'text',
    'Draadje tot hier gelezen - 1 blijft ongelezen',
  );
});

/** `count` unread messages, oldest first, as the window endpoint answers. */
function unreadWindow(count: number) {
  const ids = Array.from({ length: count }, (_, i) => `u${i + 1}`);
  return {
    channel_id: 'ch-1',
    unread_count: 45,
    unread_post_ids: ids,
    messages: ids.map((id, i) => message(id, 60 - i)),
    current_user: currentUser(),
  };
}

// The cursor names the FIRST UNREAD post, so the id sent is the oldest message
// the user did NOT see. Two messages arrive while the last one is being read:
// the newest fetched (u31), the newest seen (u29) and the right answer (u30)
// are three different ids, so the assertion tells the conventions apart. The
// window stays under its limit, so nothing loads by itself here.
test('the channel cursor names the oldest unseen post, not the newest fetched', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row({ unread_count: 45 })]);
  let fetches = 0;
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) => {
    fetches += 1;
    // The re-fetch the button makes before giving up finds two more.
    return route.fulfill({ json: unreadWindow(fetches === 1 ? 29 : 31) });
  });
  let channelRead: { post_id: string } | null = null;
  let readAllCalls = 0;
  await page.route('**/api/mm/unread/channels/ch-1/read', (route) => {
    channelRead = route.request().postDataJSON();
    return route.fulfill({
      json: { channel_id: 'ch-1', previous_last_viewed_at: 0 },
    });
  });
  await page.route('**/api/mm/unread/channels/ch-1/read-all', (route) => {
    readAllCalls += 1;
    return route.fulfill({ json: { channel_id: 'ch-1', previous_last_viewed_at: 0 } });
  });

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await expect(page.locator('li[data-post-id="u29"]')).toBeAttached();

  const doneButton = page.getByTestId('done-here');
  await page.locator('li[data-post-id="u29"]').scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => doneButton.getAttribute('text')).toBe('Tot hier gelezen');
  await doneButton.click();

  await expect.poll(() => channelRead).not.toBeNull();
  expect(channelRead!.post_id).toBe('u30');
  expect(readAllCalls).toBe(0);
});

// Unread messages are not opt-in: the window widens on scrolling to its end,
// with no button to press. The bounded-write half of this - a full window is
// never cleared through read-all - is asserted in UnreadMessageList.test.ts,
// where the seen set can be named message by message.
test('reaching the end of the window loads further unread messages', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row({ unread_count: 100 })]);
  const limits: number[] = [];
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) => {
    const after = Number(new URL(route.request().url()).searchParams.get('limit_after') ?? 30);
    limits.push(after);
    // A channel with more unread than the window fills whatever is asked for.
    return route.fulfill({ json: unreadWindow(after) });
  });

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await expect(page.locator('li[data-post-id="u30"]')).toBeAttached();
  await expect(page.getByRole('button', { name: /Toon latere berichten/ })).toHaveCount(0);

  await page.locator('li[data-post-id="u30"]').scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 600);

  await expect(page.locator('li[data-post-id="u31"]')).toBeAttached();
  expect(limits).toContain(60);
});

test('a row opens at its first unread message, and pages back on request', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row({ unread_count: 1 })]);
  const befores: number[] = [];
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) => {
    const before = Number(new URL(route.request().url()).searchParams.get('limit_before'));
    befores.push(before);
    const history = Array.from({ length: before }, (_, i) => message(`h${i}`, 90 - i));
    return route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p1'],
        messages: [...history, message('p1', 5)],
        // Twenty messages of history, then nothing older.
        has_earlier: before < 20,
        current_user: currentUser(),
      },
    });
  });

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await expect(page.getByText('bericht p1')).toBeVisible();
  expect(befores).toEqual([0]);
  await expect(page.locator('li[data-post-id]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Toon eerdere berichten' }).click();
  await expect(page.locator('li[data-post-id]')).toHaveCount(21);
  expect(befores).toEqual([0, 20]);
  await expect(page.getByRole('button', { name: /eerdere berichten/ })).toHaveCount(0);
});

/** Where the element sits in the viewport. */
const viewportTop = (page: Page, id: string) =>
  page.locator(`li[data-post-id="${id}"]`).evaluate((el) => el.getBoundingClientRect().top);

test('earlier messages appear above the reader, who stays where they were', async ({ page }) => {
  await stubAccounts(page);
  // Unread below the reader too, or the page has no room to scroll back to them.
  const unread = Array.from({ length: 10 }, (_, i) => message(`u${i}`, 20 - i));
  await stubUnread(page, [row({ unread_count: unread.length })]);
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) => {
    const before = Number(new URL(route.request().url()).searchParams.get('limit_before'));
    const history = Array.from({ length: before }, (_, i) => message(`h${i}`, 90 - i));
    return route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: unread.length,
        unread_post_ids: unread.map((m) => m.post_id),
        messages: [...history, ...unread],
        has_earlier: before < 20,
        current_user: currentUser(),
      },
    });
  });

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await expect(page.getByText('bericht u0')).toBeVisible();
  const top = await viewportTop(page, 'u0');

  await page.getByRole('button', { name: 'Toon eerdere berichten' }).click();
  await expect(page.locator('li[data-post-id]')).toHaveCount(30);

  await expect.poll(async () => Math.abs((await viewportTop(page, 'u0')) - top)).toBeLessThan(2);
  await expect(page.locator('li[data-post-id="h0"]')).not.toBeInViewport();
});

test('earlier replies open above the unread one, which stays where it was', async ({ page }) => {
  await stubAccounts(page);
  const later = Array.from({ length: 10 }, (_, i) => message(`p${i}`, 9 - i));
  await stubUnread(page, [row({ unread_count: 11, threads: [{ id: 'root-1' }] })]);
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: later.length,
        unread_post_ids: later.map((m) => m.post_id),
        messages: later,
        current_user: currentUser(),
      },
    }),
  );
  const earlier = Array.from({ length: 15 }, (_, i) =>
    message(`e${i}`, 80 - i, { is_root: false }),
  );
  await page.route('**/api/mm/unread/threads/root-1/posts*', (route) =>
    route.fulfill({
      json: {
        thread_id: 'root-1',
        channel_id: 'ch-1',
        unread_post_ids: ['r1'],
        messages: [
          message('root-1', 90, { is_root: true }),
          ...earlier,
          message('r1', 10, { is_root: false }),
        ],
        current_user: currentUser(),
      },
    }),
  );

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await expect(page.getByText('bericht r1')).toBeVisible();
  const top = await viewportTop(page, 'r1');

  // Three of the fifteen already show; the line stands for the other twelve.
  await page.getByRole('button', { name: 'Toon 12 eerdere antwoorden' }).click();
  await expect(page.locator('li[data-post-id="e0"]')).toBeAttached();

  await expect.poll(async () => Math.abs((await viewportTop(page, 'r1')) - top)).toBeLessThan(2);
  await expect(page.locator('li[data-post-id="root-1"]')).not.toBeInViewport();
});

test('expanding a row fetches its messages', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row()]);
  let fetched = 0;
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) => {
    fetched += 1;
    return route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p1'],
        messages: [message('p1', 5, { message: 'hallo daar' })],
        current_user: currentUser(),
      },
    });
  });

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();

  await expect(page.getByText('hallo daar')).toBeVisible();
  expect(fetched).toBeGreaterThan(0);
});

test('replying to an unread message posts it into the thread, without a card', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row()]);
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p1'],
        messages: [message('p1', 5, { message: 'hallo daar' })],
        current_user: currentUser(),
      },
    }),
  );
  let sent: Record<string, unknown> | null = null;
  let cardsCreated = 0;
  await page.route('**/api/cards/from-post', (route) => {
    cardsCreated += 1;
    return route.fulfill({ status: 404, json: { detail: 'gone' } });
  });
  await page.route('**/api/mm/reply', (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: {
        post_id: 'p2',
        channel_id: 'ch-1',
        root_id: 'p1',
        outgoing_id: '22222222-2222-2222-2222-222222222222',
        created_at: Date.now(),
      },
    });
  });

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await expect(page.getByText('hallo daar')).toBeVisible();

  const bar = page.locator('li[data-post-id="p1"] .wg-message-actions');
  // At rest it is transparent, but present and hit-testable through hover.
  expect(await bar.evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
  await page.locator('li[data-post-id="p1"]').hover();
  await expect
    .poll(() => bar.evaluate((el) => getComputedStyle(el).opacity))
    .toBe('1');
  // The key the tooltip shows reaches the inner button a screen reader meets.
  await expect(bar.getByTestId('message-action-reply').getByRole('button')).toHaveAccessibleName(
    'Antwoord op het bericht van Sam Bakker, 5 min geleden R',
  );
  await bar.getByTestId('message-action-reply').click();

  // The shared composer, with its destination and scheduling controls.
  await expect(page.getByRole('button', { name: 'Bestemming en planning' })).toBeVisible();
  await page.locator('[contenteditable]').first().fill('Dank je');
  await page.getByRole('button', { name: 'Verzend', exact: true }).click();

  await expect.poll(() => sent, { timeout: 15_000 }).not.toBeNull();
  expect(sent).toMatchObject({
    account_id: accountId,
    channel_id: 'ch-1',
    post_id: 'p1',
    message: 'Dank je',
  });
  // No card is filed as a side effect of answering.
  expect(cardsCreated).toBe(0);
});

test('an open reply field keeps clear of the thread line under it', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row({ unread_count: 0, threads: [{ id: 'root-1' }] })]);
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 0,
        unread_post_ids: [],
        messages: [],
        current_user: currentUser(),
      },
    }),
  );
  await page.route('**/api/mm/unread/threads/root-1/posts*', (route) =>
    route.fulfill({
      json: {
        thread_id: 'root-1',
        channel_id: 'ch-1',
        unread_post_ids: ['r1'],
        messages: [
          message('root-1', 40, { message: 'de vraag' }),
          message('r1', 15, { message: 'eerste antwoord', is_root: false }),
        ],
        current_user: currentUser(),
      },
    }),
  );

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  const root = page.locator('li[data-post-id="root-1"]');
  await root.hover();
  await root.getByTestId('message-action-reply').click();

  const composer = page.locator('[data-composer-row]');
  await expect(composer).toBeVisible();
  await expect
    .poll(async () => {
      const above = (await composer.boundingBox())!;
      const line = (await page.getByTestId('thread-footer').boundingBox())!;
      return line.y - (above.y + above.height);
    })
    .toBeGreaterThanOrEqual(8);
});

test('a failing fetch shows the error state, not an empty one', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row()]);
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({ status: 502, json: { detail: 'mattermost unreachable' } }),
  );

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();

  // The default retry (3 attempts, exponential backoff) delays isError past
  // the assertion's default timeout, so this one gets a longer one.
  await expect(page.getByText('Berichten laden is mislukt')).toBeVisible({ timeout: 15_000 });
  // A point-in-time check, not a poll: proves the empty-state text never
  // rendered while the fetch was pending, rather than merely being gone now.
  expect(await page.getByText('Geen berichten om te tonen').isVisible()).toBe(false);
});

test('m opens the focused message in Mattermost, not the row\'s first one', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row()]);
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 2,
        unread_post_ids: ['p1', 'p2'],
        messages: [message('p1', 100), message('p2', 200)],
        has_earlier: false,
        current_user: currentUser(),
      },
    }),
  );

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await expect(page.locator('[data-post-id="p2"]')).toBeAttached();

  // The link lives in each message's own menu, so the row holds one per
  // message - which is exactly why the shortcut has to scope to the focused
  // message rather than to the row around it.
  const linkFor = (postId: string) =>
    page.locator(`li[data-post-id="${postId}"] [data-testid="message-open-mm"]`);
  await expect(linkFor('p1')).toHaveAttribute('href', 'https://mm.example.com/rijk/pl/p1');
  await expect(linkFor('p2')).toHaveAttribute('href', 'https://mm.example.com/rijk/pl/p2');

  // Focus the second message the way the arrows do, then press m. The new tab
  // is intercepted so the test asserts on the URL rather than on a real open.
  await page.evaluate(() => {
    (window as unknown as { __opened: string[] }).__opened = [];
    window.open = ((url: string) => {
      (window as unknown as { __opened: string[] }).__opened.push(url);
      return null;
    }) as typeof window.open;
  });

  // Both messages, because one alone proves nothing: a shortcut that always
  // opened the row's first link would still pass on whichever message happens
  // to come first in the DOM.
  for (const postId of ['p2', 'p1']) {
    await page.locator(`[data-post-id="${postId}"]`).evaluate((el) => (el as HTMLElement).focus());
    await page.keyboard.press('m');
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened.at(-1)))
      .toBe(`https://mm.example.com/rijk/pl/${postId}`);
  }

  // The menu item opens a new tab too, through its own target, and Waggle's tab
  // stays where it is.
  const here = page.url();
  await page.context().route('https://mm.example.com/**', (route) => route.fulfill({ body: '' }));
  await page
    .locator('li[data-post-id="p2"]')
    .getByRole('button', { name: /^Meer acties voor het bericht/ })
    .press('Enter');
  const [tab] = await Promise.all([
    page.context().waitForEvent('page'),
    page.getByRole('menuitem', { name: 'Openen in Mattermost' }).click(),
  ]);
  await expect(tab).toHaveURL('https://mm.example.com/rijk/pl/p2');
  expect(page.url()).toBe(here);
});

test('the menu of a message copies its link', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await stubAccounts(page);
  await stubUnread(page, [row()]);
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p1'],
        messages: [message('p1', 5)],
        has_earlier: false,
        current_user: currentUser(),
      },
    }),
  );

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await page
    .locator('li[data-post-id="p1"]')
    .getByRole('button', { name: /^Meer acties voor het bericht/ })
    .press('Enter');
  await page.getByRole('menuitem', { name: 'Kopieer link' }).click();

  await expect(page.getByText('Link gekopieerd')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('https://mm.example.com/rijk/pl/p1');
});

test('"Tot hier gelezen" names the oldest post that was never actually seen', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 400 });
  await stubAccounts(page);
  await stubUnread(page, [row({ unread_count: 4 })]);
  // Far more messages than a 400px viewport can hold whatever a platform's
  // text metrics are: at twelve this fitted on the CI runner's Linux fonts,
  // every message counted as seen, and the bounded write never happened.
  const messages = Array.from({ length: 40 }, (_, i) => message(`p${i + 1}`, 400 - i * 10));
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 4,
        unread_post_ids: ['p37', 'p38', 'p39', 'p40'],
        messages,
        current_user: currentUser(),
      },
    }),
  );
  let readBody: { account_id: string; post_id: string } | null = null;
  await page.route('**/api/mm/unread/channels/ch-1/read', (route) => {
    readBody = route.request().postDataJSON();
    return route.fulfill({
      json: { channel_id: 'ch-1', previous_last_viewed_at: 0 },
    });
  });

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await expect(page.locator('[data-post-id="p40"]')).toBeAttached();

  const doneButton = page.getByTestId('done-here');
  // Scroll p38's bottom to the viewport edge: everything up to it has passed
  // by (seen), p39 and p40 have not - the cursor names the oldest of those.
  //
  // Polled, and the scroll repeated inside the poll, because the seen set is
  // filled by an IntersectionObserver against a list that is still settling:
  // a single scroll-then-assert passed about half the time, and the failure
  // was the whole channel counting as seen, which routes the click to the
  // unbounded write and leaves this test asserting nothing. The label is the
  // app's own account of what it will leave unread, so it synchronises on the
  // state the click depends on rather than on a proxy for it.
  await expect
    .poll(async () => {
      await page
        .locator('[data-post-id="p38"]')
        .evaluate((el) => el.scrollIntoView({ block: 'end' }));
      // Message heights are fractional, so "bottom exactly at the fold" can
      // land half a pixel below it: two more pixels put p38 unambiguously past.
      await scrollPageBy(page, 2);
      // The label lives on the custom element's own `text` property, not in
      // its light DOM: textContent() reads empty here.
      return doneButton.evaluate((el) => (el as unknown as { text?: string }).text ?? '');
    })
    .toContain('2 blijven ongelezen');

  // dispatchEvent, not click(): the button sits below the messages, so
  // click()'s scroll-into-view drags the tail past the fold, the observer
  // marks it seen, and the handler takes the everything-seen branch instead -
  // which is what made this test pass about half the time. The cursor logic is
  // what is under test here, not what a scroll does to the seen set.
  await doneButton.dispatchEvent('click');
  await expect.poll(() => readBody).toEqual({ account_id: accountId, post_id: 'p39' });
});

test('a channel read to the bottom clears, instead of coming back on the next poll', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row({ unread_count: 2 })]);
  // Two messages in a tall viewport: the whole list plus the action row under
  // it are on screen from the start, so nothing is left unseen to bound with.
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 2,
        unread_post_ids: ['p1', 'p2'],
        messages: [message('p1', 20), message('p2', 10)],
        current_user: currentUser(),
      },
    }),
  );
  let readAllBody: { account_id: string } | null = null;
  let readCalled = false;
  await page.route('**/api/mm/unread/channels/ch-1/read-all', (route) => {
    readAllBody = route.request().postDataJSON();
    return route.fulfill({ json: { channel_id: 'ch-1', previous_last_viewed_at: 0 } });
  });
  await page.route('**/api/mm/unread/channels/ch-1/read', (route) => {
    readCalled = true;
    return route.fulfill({ json: { channel_id: 'ch-1', previous_last_viewed_at: 0 } });
  });

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await expect(page.getByText('bericht p2')).toBeVisible();

  const doneButton = page.getByTestId('done-here');
  await expect
    .poll(() => doneButton.evaluate((el) => (el as unknown as { disabled?: boolean }).disabled))
    .toBe(false);
  await doneButton.click();

  // The everything-seen path: read-all, after the refetch confirmed it, and
  // never the bounded write - which has no post left to name here.
  await expect.poll(() => readAllBody).toEqual({ account_id: accountId });
  expect(readCalled).toBe(false);
  await expect(page.getByText(/bijgewerkt/)).toHaveCount(0);
});

test('rows on one page join the shared arrow-key navigation model', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [
    row({ channel_id: 'a1', display_name: 'a-kanaal', priority: 'top' }),
    row({ channel_id: 'a2', display_name: 'b-kanaal', priority: 'top' }),
    // Feed priority: lives on Meelezen, not on this page - proves the arrow
    // nav never crosses into rows the Postvak does not render at all.
    row({ channel_id: 'f1', display_name: 'c-kanaal', priority: 'feed' }),
  ]);
  await login(page);
  await page.goto('/');

  // Focus, not click: a click also toggles the row open, which is not what
  // this test is about.
  await page.getByRole('button', { name: /^a-kanaal,/ }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('button', { name: /^b-kanaal,/ })).toBeFocused();

  // Last row on the page: ArrowDown is a no-op (no section to flow into
  // anymore, both pages being flat lists now).
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('button', { name: /^b-kanaal,/ })).toBeFocused();
  await expect(page.getByRole('button', { name: /^c-kanaal,/ })).toHaveCount(0);
});

test('every per-message action is reachable by keyboard and visible without hover', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row()]);
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p1'],
        messages: [message('p1', 5)],
        current_user: currentUser(),
      },
    }),
  );
  await login(page);
  await page.goto('/');

  const header = page.getByRole('button', { name: /^algemeen,/ });
  await header.click();
  const react = page.locator('li[data-post-id="p1"] [data-testid="message-action-react"]');
  // Tab before the message is drawn skips its actions.
  await expect(react).toBeVisible();
  await header.focus();

  // The placement menu sits beside the header button, so it is the first stop
  // after it - always there, no hover involved.
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('row-menu')).toBeFocused();

  // The whole window is loaded, so there is no context loader to pass: the
  // floating action bar is the next stop inside the row. It is revealed by
  // hover but not gated by it - Tab reaches all of its buttons, and
  // focus-within brings the bar into view.
  await page.keyboard.press('Tab');
  await expect(react).toBeFocused();
  const bar = page.locator('li[data-post-id="p1"] .wg-message-actions');
  // Polled, not read once: the reveal is a 120ms opacity transition.
  await expect.poll(() => bar.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');

  await page.keyboard.press('Tab');
  const reply = page.locator('li[data-post-id="p1"] [data-testid="message-action-reply"]');
  await expect(reply).toBeFocused();

  await page.keyboard.press('Tab');
  const more = page.locator('li[data-post-id="p1"] [data-testid="message-action-more"]');
  await expect(more).toBeFocused();

  await page.keyboard.press('Tab');
  const doneButton = page.getByTestId('done-here');
  await expect(doneButton).toBeFocused();
  expect(await doneButton.evaluate((el) => getComputedStyle(el).opacity)).not.toBe('0');
});

test('reacting to an unread message is keyboard-operable and writes no card', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row()]);
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p1'],
        messages: [message('p1', 5)],
        current_user: currentUser(),
      },
    }),
  );
  const reactionCalls: string[] = [];
  await page.route('**/api/mm/reactions', (route) => {
    reactionCalls.push(route.request().postData() ?? '');
    return route.fulfill({ status: 201, json: { emoji: 'rocket' } });
  });
  // A card would have to be written through one of these; none may be.
  const cardWrites: string[] = [];
  await page.route('**/api/cards**', (route) => {
    if (route.request().method() !== 'GET') cardWrites.push(route.request().url());
    return route.fallback();
  });

  await login(page);
  await page.goto('/');
  const header = page.getByRole('button', { name: /^algemeen,/ });
  await header.click();
  const react = page.locator('li[data-post-id="p1"] [data-testid="message-action-react"]');
  // Tab before the message is drawn skips its actions.
  await expect(react).toBeVisible();
  await header.focus();

  // Tabbed to, not focused by script: the point is that a keyboard reaches the
  // control at all. The row's own placement menu is the stop in between.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(react).toBeFocused();
  // The state reaches the button inside the shadow root, as screen readers read it.
  const reactButton = page
    .locator('li[data-post-id="p1"]')
    .getByRole('button', { name: /^Reageer met een emoji/ });
  await expect(reactButton).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Enter');
  await expect(reactButton).toHaveAttribute('aria-expanded', 'true');

  // The picker hands focus to its search field, so the emoji is typed for, not
  // hunted for.
  const search = page.getByRole('searchbox', { name: 'Zoek emoji' });
  await expect(search).toBeFocused();
  await search.fill('rocket');
  // The field's own clear button is the stop in between.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const option = page.getByRole('option', { name: 'rocket' }).first();
  await expect(option).toBeFocused();
  await page.keyboard.press('Enter');

  // Visible straight away, and said out loud for anyone not looking.
  await expect(page.locator('li[data-post-id="p1"] [aria-label="rocket 1"]')).toBeVisible();
  // The reaction bar's own live region: nldd-menu carries one too, so the
  // role alone no longer picks one element out of a message.
  await expect(page.locator('li[data-post-id="p1"] span[role="status"]')).toContainText(
    'Reactie rocket toegevoegd',
  );
  // The picker is gone and focus is back where it started, not on <body>.
  await expect(page.getByRole('dialog', { name: 'Emoji kiezen' })).toHaveCount(0);
  await expect(react).toBeFocused();
  await expect(reactButton).toHaveAttribute('aria-expanded', 'false');

  // Tab reaches the new reaction and stays there while the list of who
  // reacted opens beside it: NLDD focuses a popover it opens.
  const badge = page.locator('li[data-post-id="p1"] button[aria-label="rocket 1"]');
  for (let i = 0; i < 6 && !(await badge.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(page.getByRole('tooltip', { name: 'Reageerders' })).toBeVisible();
  await expect(badge).toBeFocused();

  // Enter takes the reaction back. The badge goes with it, and focus moves to
  // the add control in the action bar instead of falling to <body>.
  const removals: string[] = [];
  await page.route('**/api/mm/reactions/**', (route) => {
    removals.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    return route.fulfill({ status: 204 });
  });
  await page.keyboard.press('Enter');
  await expect(badge).toHaveCount(0);
  await expect(react).toBeFocused();
  await expect.poll(() => removals).toEqual(['DELETE /api/mm/reactions/p1/rocket']);

  expect(reactionCalls).toHaveLength(1);
  expect(JSON.parse(reactionCalls[0]!)).toMatchObject({ channel_id: 'ch-1', emoji: 'rocket' });
  expect(cardWrites).toEqual([]);
});

test('the row menu moves a channel to the other page, by keyboard, and says where it went', async ({
  page,
}) => {
  await stubAccounts(page);
  // Starts in Meelezen, and got there by itself: nothing of the user's to clear.
  let priority = 'feed';
  await page.route('**/api/mm/unread?*', (route) =>
    route.fulfill({ json: { items: [row({ priority })] } }),
  );
  const triageCalls: unknown[] = [];
  await page.route('**/api/mm/unread/triage*', (route) => {
    const request = route.request();
    if (request.method() === 'PUT') {
      const body = request.postDataJSON();
      triageCalls.push(body);
      priority = body.priority;
      return route.fulfill({ json: { ...body } });
    }
    triageCalls.push({ method: 'DELETE', url: request.url() });
    priority = 'feed';
    return route.fulfill({ json: { cleared: true } });
  });

  await login(page);
  await page.goto('/meelezen');
  await expect(page.getByRole('button', { name: /^algemeen,/ })).toBeVisible();

  // Opened from the keyboard: the trigger is a normal tab stop and the menu
  // takes it from there. Pressed on the inner button of the custom element,
  // which is what a Tab actually lands on.
  await page.getByRole('button', { name: 'Plaatsing van algemeen' }).press('Enter');
  // A lasting setting shown as its state: the page it is on is the checked one.
  // Not chained off the group: its role sits in nldd-menu-group's shadow root,
  // and the items are slotted light DOM, so DOM scoping never finds them.
  await expect(page.getByRole('group', { name: 'Berichten afleveren in' })).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: 'Meelezen' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  const item = page.getByRole('menuitemradio', { name: 'Postvak' });
  await expect(item).toHaveAttribute('aria-checked', 'false');
  await item.click();

  // The row leaves the page it was on, and a notification says where it went rather
  // than letting it vanish without a trace. Filtered: nldd-menu carries a live
  // region of its own, so the role alone matches more than the notification.
  await expect(page.getByRole('status').filter({ hasText: 'Postvak' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^algemeen,/ })).toHaveCount(0);
  expect(triageCalls).toEqual([
    { account_id: accountId, scope: 'channel', scope_id: 'ch-1', priority: 'top' },
  ]);

  // And it is really there, across a reload.
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^algemeen,/ })).toBeVisible();
});

test('a channel the user placed itself offers the sidebar its say back', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row({ priority: 'top', priority_source: 'channel_rule' })]);
  let cleared = false;
  await page.route('**/api/mm/unread/triage*', (route) => {
    cleared = route.request().method() === 'DELETE';
    return route.fulfill({ json: { cleared: true } });
  });

  await login(page);
  await page.goto('/');
  await page.getByTestId('row-menu').click();

  // Why the channel did not move along with Mattermost, and how to hand it
  // back.
  await expect(page.getByText('Je Mattermost-instellingen verplaatsen het niet meer')).toBeVisible();
  await page.getByRole('menuitem', { name: 'Laat Mattermost weer bepalen' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Mattermost bepaalt weer' })).toBeVisible();
  expect(cleared).toBe(true);
});

test('the message menu puts a message on a list and says where it went', async ({
  page,
}) => {
  await stubAccounts(page);
  await stubUnread(page, [row()]);
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p1'],
        messages: [message('p1', 5)],
        current_user: currentUser(),
      },
    }),
  );
  let promoted: Record<string, unknown> | null = null;
  await page.route('**/api/cards/from-post', (route) => {
    promoted = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: { created: true, card: { id: 'card-1' } },
    });
  });

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();

  await page
    .getByRole('button', { name: 'Meer acties voor het bericht van Sam Bakker' })
    .press('Enter');
  await page.getByRole('menuitem', { name: 'Zet op doe nu' }).click();

  const notification = page.getByRole('status').filter({ hasText: 'Doe nu' });
  await expect(notification).toBeVisible();
  expect(promoted).toEqual({
    account_id: accountId,
    channel_id: 'ch-1',
    post_id: 'p1',
    track: 'todo',
    stage: 'doe-nu',
  });
});

test('a message that already had a card is said to be revived, not silently moved', async ({
  page,
}) => {
  await stubAccounts(page);
  await stubUnread(page, [row()]);
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p1'],
        messages: [message('p1', 5)],
        current_user: currentUser(),
      },
    }),
  );
  // 200 rather than 201: the endpoint revived a card that was already there.
  await page.route('**/api/cards/from-post', (route) =>
    route.fulfill({ status: 200, json: { created: false, card: { id: 'card-1' } } }),
  );

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await page.locator('li[data-post-id="p1"]').hover();
  await page
    .getByRole('button', { name: 'Meer acties voor het bericht van Sam Bakker' })
    .click();
  await page.getByRole('menuitem', { name: 'Zet op leeslijst' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'al een kaart' })).toContainText(
    'leeslijst',
  );
});

test('with one server there is no tab bar', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row()]);
  await login(page);
  await page.goto('/');

  await expect(page.getByRole('button', { name: /^algemeen,/ })).toBeVisible();
  await expect(page.getByRole('tablist')).toHaveCount(0);
  await expect(mainPage(page).getByRole('heading', { level: 2 })).toHaveCount(0);
});

test('with two servers the tab bar filters both pages and is remembered', async ({ page }) => {
  await page.route('**/api/accounts', (route) =>
    route.fulfill({
      json: { accounts: [account(), account({ id: 'a2', label: 'Community', base_url: 'https://mm2.example.com' })] },
    }),
  );
  await page.route('**/api/mm/unread?*', (route) => {
    const second = new URL(route.request().url()).searchParams.get('account_id') === 'a2';
    const items = second
      ? [row({ channel_id: 'ch-3', display_name: 'forum', unread_count: 4 }), row({ channel_id: 'ch-4', display_name: 'meelees', priority: 'feed', unread_count: 1 })]
      : [row({ channel_id: 'ch-1', display_name: 'algemeen', unread_count: 3 }), row({ channel_id: 'ch-2', display_name: 'beleid', unread_count: 5 })];
    return route.fulfill({ json: { items } });
  });
  await login(page);
  await page.goto('/');

  // Not scoped to the tablist: the tabs are slotted into it, not its DOM
  // descendants, so a chained locator finds none.
  await expect(page.getByRole('tablist', { name: 'Servers' })).toBeVisible();
  await expect(page.getByRole('tab')).toHaveText(['Alle servers (12)', 'Rijksoverheid (8)', 'Community (4)']);
  await expect(page.getByRole('tabpanel', { name: 'Alle servers (12)' })).toBeVisible();
  await expect(mainPage(page).getByRole('heading', { level: 2 })).toHaveText(['Rijksoverheid', 'Community']);

  // Each server is its own keyboard group: Tab past a row's last control
  // lands on the next server's first row, not on the next row.
  await page.getByRole('button', { name: /^algemeen,/ }).focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: /^forum,/ })).toBeFocused();

  await page.getByRole('tab', { name: 'Community (4)' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Community (4)' })).toBeVisible();
  await expect(page.locator('li[data-card-id]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^forum,/ })).toBeVisible();
  await expect(mainPage(page).getByRole('heading', { level: 2 })).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole('tab', { name: 'Community (4)' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('li[data-card-id]')).toHaveCount(1);

  // Meelezen shares the choice, and counts its own rows.
  await page.goto('/meelezen');
  await expect(page.getByRole('tab', { name: 'Community (1)' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'Rijksoverheid (0)' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^meelees,/ })).toBeVisible();
});

test('a team avatar keeps its light disc in dark mode, as Mattermost draws its logos', async ({ page }) => {
  // 1x1 fully transparent PNG: whatever shows is the avatar's own backdrop.
  const transparentPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  );
  await stubAccounts(page);
  await stubUnread(page, [
    row({ channel_id: 'ch-1', display_name: 'algemeen', team_id: 't1' }),
    row({ channel_id: 'ch-2', display_name: 'beleid', team_id: 't2', team_display_name: 'Beleid' }),
  ]);
  await page.route('**/api/mm/team-image/**', (route) =>
    route.request().url().includes('/t1?')
      ? route.fulfill({ contentType: 'image/png', body: transparentPng })
      : route.fulfill({ status: 404 }),
  );
  await page.emulateMedia({ colorScheme: 'dark' });
  await login(page);
  await page.goto('/');

  const rowOf = (name: RegExp) =>
    page.locator('li[data-nav-id]').filter({ has: page.getByRole('button', { name }) });
  const logo = rowOf(/^algemeen,/).locator('nldd-avatar');
  const fallback = rowOf(/^beleid,/).locator('nldd-avatar');
  await expect(logo.locator('img')).toBeVisible();
  await expect(fallback.locator('.avatar__initials')).toBeVisible();

  const colours = (el: Element) => {
    // Computed colours come back as oklch(); paint them to read plain RGB.
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const rgb = (color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };
    const root = el.shadowRoot!;
    const initials = root.querySelector('.avatar__initials');
    return {
      disc: rgb(getComputedStyle(root.querySelector('.avatar')!).backgroundColor),
      initials: initials ? rgb(getComputedStyle(initials).color) : [],
      page: rgb(getComputedStyle(document.body).backgroundColor),
    };
  };
  const onLogo = await logo.evaluate(colours);
  const onFallback = await fallback.evaluate(colours);

  // Control: the page really is dark, or the assertions below prove nothing.
  expect(onLogo.page[0]).toBeLessThan(80);
  expect(Math.min(...onLogo.disc)).toBeGreaterThan(200);
  // A failed image cannot be told apart from outside the avatar, so the
  // initials disc is light too and needs dark initials to stay readable.
  expect(Math.min(...onFallback.disc)).toBeGreaterThan(200);
  expect(onFallback.initials[0]).toBeLessThan(80);
});

test('hovering a row lights it up to and including its menu, which stays its own target', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row({ mention_count: 2 })]);
  await login(page);
  await page.goto('/');

  const toggle = page.getByRole('button', { name: /^algemeen,/ });
  const menu = page.getByTestId('row-menu');
  // The menu's nearest painted ancestor, or null when nothing behind it is lit.
  const litBehindMenu = () =>
    menu.evaluate((el) => {
      const menuBox = el.getBoundingClientRect();
      for (let node = el.parentElement; node && node.tagName !== 'LI'; node = node.parentElement) {
        if (getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0)') continue;
        const box = node.getBoundingClientRect();
        const name = node.querySelector('button[aria-expanded]')!;
        return box.right >= menuBox.right && node.contains(name);
      }
      return null;
    });
  const plate = () => menu.evaluate((el) => getComputedStyle(el).backgroundColor);

  await page.mouse.move(0, 0);
  expect(await litBehindMenu()).toBeNull();

  await toggle.hover();
  expect(await litBehindMenu()).toBe(true);
  expect(await plate()).toBe('rgba(0, 0, 0, 0)');

  await menu.hover();
  expect(await litBehindMenu()).toBe(true);
  expect(await plate()).not.toBe('rgba(0, 0, 0, 0)');

  await menu.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

test('an @-mention in the stream resolves on the row\'s channel and opens a profile card', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row()]);
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p1'],
        messages: [message('p1', 5, { message: 'vraag aan @alice en @ghost' })],
        current_user: currentUser(),
      },
    }),
  );
  let resolveBody: Record<string, unknown> | null = null;
  await page.route('**/api/mm/resolve-mentions', (route) => {
    resolveBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        users: {
          alice: {
            user_id: 'mm-alice',
            username: 'alice',
            display_name: 'Alice Anderson',
            avatar_version: 0,
            position: 'Senior Engineer',
          },
        },
      },
    });
  });
  await page.route('**/api/mm/avatar/**', (route) => route.fulfill({ status: 404 }));

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();

  const mention = page.locator('li[data-post-id="p1"] button.mm-mention[data-mm-user="alice"]');
  await expect(mention).toHaveText('@Alice Anderson');
  expect(resolveBody).toEqual({ account_id: accountId, channel_id: 'ch-1', names: ['alice', 'ghost'] });
  await expect(page.locator('li[data-post-id="p1"]')).toContainText('@ghost');

  await mention.click();
  const popover = page.getByRole('dialog', { name: 'Profiel van Alice Anderson' });
  await expect(popover).toBeVisible();
  await expect(popover.getByRole('link', { name: /Open in Mattermost/i })).toHaveAttribute(
    'href',
    'https://mm.example.com/rijk/messages/@alice',
  );
});

test('a long code block, URL or table stays inside its message on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubAccounts(page);
  await stubUnread(page, [row({ unread_count: 1 })]);
  const long =
    'Zie https://gitlab.example.org/organisatie/team/project/-/merge_requests/12345/diffs?commit_id=abcdef0123456789abcdef0123456789abcdef01\n\n' +
    '```\n<nldd-menu variant="listbox" accessible-label="Zoeksuggesties" anchor="q"><nldd-menu-item text="Suggestie 1"></nldd-menu-item></nldd-menu>\n```\n\n' +
    '| kolom | https://example.org/een/hele/lange/url/in/een/tabelcel/die/niet/breekt |\n|---|---|\n| a | b |';
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p1'],
        messages: [message('p1', 5, { message: long })],
        current_user: currentUser(),
      },
    }),
  );

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  const item = page.locator('li[data-post-id="p1"]');
  await expect(item.locator('pre')).toBeVisible();

  const spill = await item.evaluate((li) => {
    const edge = li.getBoundingClientRect().right;
    return [...li.querySelectorAll('.wg-prose, .wg-prose > *')]
      .map((el) => Math.round(el.getBoundingClientRect().right - edge))
      .filter((px) => px > 0);
  });
  expect(spill).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('a table is framed, hugs a narrow body and scrolls a wide one inside its message', async ({ page }) => {
  await stubAccounts(page);
  await stubUnread(page, [row({ unread_count: 1 })]);
  const tables =
    '| kolom | waarde |\n|---|---|\n| a | b |\n\n' +
    '| Naam | Link | Status | Eigenaar | Opmerking |\n|---|---|---|---|---|\n' +
    '| Release | https://example.org/een/hele/lange/url/in/een/tabelcel/die/niet/breekt | Open | Sam | Wacht op review |';
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p1'],
        messages: [message('p1', 5, { message: tables })],
        current_user: currentUser(),
      },
    }),
  );

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  const item = page.locator('li[data-post-id="p1"]');
  await expect(item.locator('table')).toHaveCount(2);

  // Desktop and phone: display: table on a wide container would overflow.
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const [narrow, wide] = await item.locator('table').evaluateAll((els) =>
      els.map((t) => {
        const prose = t.closest('.wg-prose')!.getBoundingClientRect();
        const box = t.getBoundingClientRect();
        return {
          border: getComputedStyle(t).borderTopStyle,
          th: getComputedStyle(t.querySelector('th')!).fontWeight,
          hugs: box.width < prose.width,
          inside: box.right <= prose.right + 0.5,
          scrolls: t.scrollWidth > t.clientWidth,
        };
      }),
    );
    expect(narrow).toMatchObject({ border: 'solid', th: '600', hugs: true, inside: true });
    expect(wide).toMatchObject({ border: 'solid', inside: true, scrolls: true });
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('a message starts at the edge of the page, its menu right under that of the channel', async ({ page }) => {
    await stubAccounts(page);
    await stubUnread(page, [row()]);
    await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
      route.fulfill({
        json: {
          channel_id: 'ch-1',
          unread_count: 1,
          unread_post_ids: ['p1'],
          messages: [message('p1', 5)],
          current_user: currentUser(),
        },
      }),
    );
    await login(page);
    await page.goto('/');
    await page.getByRole('button', { name: /^algemeen,/ }).click();

    const item = page.locator('li[data-post-id="p1"]');
    const box = async (l: import('@playwright/test').Locator) => (await l.boundingBox())!;
    const text = await box(item.locator('.wg-prose'));
    expect(text.x).toBeCloseTo(16, 0);
    expect(text.width).toBeCloseTo(358, 0);

    const centre = (b: { x: number; y: number; width: number; height: number }) =>
      ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
    const menu = centre(await box(item.getByTestId('message-action-more')));
    const channelMenu = centre(await box(page.getByTestId('row-menu')));
    const avatar = centre(await box(item.locator('nldd-avatar').first()));
    expect(Math.abs(menu.x - channelMenu.x)).toBeLessThan(1);
    expect(Math.abs(menu.y - avatar.y)).toBeLessThan(1);
  });

  test('a long press on a reaction shows every reaction as a tab, without reacting', async ({ page }) => {
    await stubAccounts(page);
    await stubUnread(page, [row()]);
    const reactor = (id: string, name: string) =>
      ({ user_id: id, display_name: name, username: id, avatar_version: 0, mine: false });
    await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
      route.fulfill({
        json: {
          channel_id: 'ch-1',
          unread_count: 1,
          unread_post_ids: ['p1'],
          messages: [
            message('p1', 5, {
              reactions: [
                { emoji: 'tada', count: 1, mine: false, reactors: [reactor('u2', 'Noor Visser')] },
                {
                  emoji: 'eyes',
                  count: 2,
                  mine: false,
                  reactors: [reactor('u3', 'Alex de Vries'), reactor('u4', 'Kim de Boer')],
                },
              ],
            }),
          ],
          current_user: currentUser(),
        },
      }),
    );
    const reactionCalls: string[] = [];
    await page.route('**/api/mm/reactions**', (route) => {
      reactionCalls.push(route.request().method());
      return route.fulfill({ status: 201, json: { emoji: 'tada' } });
    });

    await login(page);
    await page.goto('/');
    await page.getByRole('button', { name: /^algemeen,/ }).click();
    const badge = page.locator('li[data-post-id="p1"] [aria-label="tada 1"]');
    await badge.scrollIntoViewIfNeeded();
    const box = (await badge.boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

    // Real touch input: the popover's native light dismiss only reacts to that.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    const sheet = page.getByRole('dialog', { name: 'Reacties' });
    const panel = sheet.getByRole('tabpanel');
    await expect(panel).toContainText('Noor Visser');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    // The tabs are slotted into the tablist's shadow root, so not inside it in the DOM.
    await expect(sheet.getByRole('tablist', { name: 'Emoji' })).toBeVisible();
    const tabs = sheet.getByRole('tab');
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(0)).toHaveAccessibleName('🎉 1');
    await expect(tabs.nth(1)).toHaveAccessibleName('👀 2');
    await expect(sheet.getByRole('tab', { name: '🎉 1' })).toHaveAttribute('aria-selected', 'true');
    await expect(panel).toHaveAccessibleName('🎉 1');

    // Lifting the finger is not a tap outside, and not a reaction either.
    await page.waitForTimeout(300);
    await expect(sheet).toBeVisible();
    await expect(badge).not.toHaveAttribute('popovertarget');
    await expect(badge).toHaveAttribute('aria-pressed', 'false');

    // Another tab switches the list and keeps the sheet.
    const eyes = (await sheet.getByRole('tab', { name: '👀 2' }).boundingBox())!;
    await page.touchscreen.tap(eyes.x + eyes.width / 2, eyes.y + eyes.height / 2);
    await expect(sheet.getByRole('tab', { name: '👀 2' })).toHaveAttribute('aria-selected', 'true');
    await expect(panel).toHaveAccessibleName('👀 2');
    await expect(panel.getByRole('listitem')).toContainText(['Alex de Vries', 'Kim de Boer']);
    await expect(panel).not.toContainText('Noor Visser');
    await page.waitForTimeout(300);
    await expect(sheet).toBeVisible();
    expect(reactionCalls).toEqual([]);

    await page.touchscreen.tap(195, 40);
    await expect(sheet).toHaveCount(0);

    // A short tap still reacts.
    await page.touchscreen.tap(point.x, point.y);
    await expect(page.locator('li[data-post-id="p1"] [aria-label="tada 2"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(reactionCalls).toEqual(['POST']);
  });
});
