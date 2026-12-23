/**
 * E2E for the channel page (`/kanalen/:accountId/:channelId`). Mattermost is
 * stubbed at the network boundary, same convention as kanalen.spec.ts.
 */
import type { Locator, Page } from '@playwright/test';

import type {
  ChannelHeader,
  ChannelPostsResponse,
  ThreadMessage,
  ThreadPostsResponse,
} from '../../src/types/api';
import { login } from './fixtures/login';
import { mainPage, scrollPageBy, scrollPageTo, scrollTop, sheet } from './fixtures/page';
import { expect, test } from './fixtures/stack';

const PAGE_SIZE = 30;
const CHANNEL_SIZE = 45;
const THREAD_ROOT = 'm44';

const currentUser = { user_id: 'me', username: 'me', display_name: 'Ik', avatar_version: 0, mine: false };

const algemeen: ChannelHeader = {
  channel_id: 'ch-1',
  channel_type: 'O',
  display_name: 'algemeen',
  participant_ids: [],
  team_id: 't1',
  team_name: 'rijk',
  team_display_name: 'Digitale Overheid',
  archived: false,
};

const noor: ChannelHeader = {
  channel_id: 'dm-1',
  channel_type: 'D',
  display_name: 'Noor Bakker',
  participant_ids: ['u1'],
  team_id: null,
  team_name: null,
  team_display_name: null,
  archived: false,
};

function message(id: string, minutesAgo: number, overrides: Partial<ThreadMessage> = {}): ThreadMessage {
  return {
    post_id: id,
    message: `bericht ${id}`,
    author_id: 'u1',
    author_username: 'noor',
    author_display_name: 'Noor Bakker',
    author_avatar_version: 0,
    posted_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    is_root: true,
    is_saved: false,
    root_id: '',
    attachments: [],
    reactions: [],
    reply_count: 0,
    ...overrides,
  };
}

/** m1 (oldest) to m45 (newest), with a thread of two replies under m44. */
function channelMessages(): ThreadMessage[] {
  return Array.from({ length: CHANNEL_SIZE }, (_, i) => {
    const id = `m${i + 1}`;
    return message(id, (CHANNEL_SIZE - i) * 10, id === THREAD_ROOT
      ? { reply_count: 2, last_reply_at: new Date(Date.now() - 60_000).toISOString(), is_following: false }
      : {});
  });
}

async function stubMattermost(page: Page): Promise<void> {
  await page.route('**/api/accounts', (route) => route.fulfill({
    json: {
      accounts: [{
        id: 'a1',
        provider: 'mattermost',
        label: 'Rijksoverheid',
        base_url: 'https://mm.example.com',
        connected: true,
        status: 'ok',
        status_detail: null,
        username: 'sam',
        last_verified_at: new Date().toISOString(),
      }],
    },
  }));
  await page.route('**/api/mm/unread?*', (route) => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/mm/targets**', (route) => route.fulfill({
    json: {
      items: [{
        kind: 'channel',
        channel_type: 'O',
        channel_id: 'ch-1',
        display_name: 'algemeen',
        team_id: 't1',
        team_display_name: 'Digitale Overheid',
        username: null,
        mm_user_id: null,
        avatar_version: 0,
        last_post_at: 0,
        last_viewed_at: 0,
        muted: false,
      }],
    },
  }));
}

/** Pages the way the endpoint does: the newest 30, the 30 before `before_id`
 *  or after `after_id`, or 30 on either side of `around_id`. A page asked for
 *  by one end always says the channel goes on at the other. */
async function stubChannel(
  page: Page,
  channel: ChannelHeader = algemeen,
  messages: ThreadMessage[] = channelMessages(),
): Promise<void> {
  await page.route(`**/api/mm/channels/${channel.channel_id}/posts?*`, (route) => {
    const params = new URL(route.request().url()).searchParams;
    const beforeId = params.get('before_id');
    const afterId = params.get('after_id');
    const aroundId = params.get('around_id');
    const at = (id: string): number => messages.findIndex((m) => m.post_id === id);
    let end = beforeId ? at(beforeId) : messages.length;
    let start = Math.max(0, end - PAGE_SIZE);
    if (afterId) {
      start = at(afterId) + 1;
      end = Math.min(messages.length, start + PAGE_SIZE);
    }
    if (aroundId) {
      if (at(aroundId) < 0) {
        return route.fulfill({ status: 404, json: { detail: 'message not found' } });
      }
      start = Math.max(0, at(aroundId) - PAGE_SIZE);
      end = Math.min(messages.length, at(aroundId) + PAGE_SIZE + 1);
    }
    const json: ChannelPostsResponse = {
      channel,
      messages: messages.slice(start, end),
      has_earlier: afterId ? true : start > 0,
      has_later: beforeId ? true : end < messages.length,
      anchor_post_id: aroundId,
      collapsed_threads: true,
      current_user: currentUser,
    };
    return route.fulfill({ json });
  });
  await page.route(`**/api/mm/unread/threads/${THREAD_ROOT}/posts?*`, (route) => {
    const json: ThreadPostsResponse = {
      thread_id: THREAD_ROOT,
      channel_id: channel.channel_id,
      unread_post_ids: ['r2'],
      messages: [
        messages.find((m) => m.post_id === THREAD_ROOT)!,
        message('r1', 5, { message: 'eerste antwoord', is_root: false, root_id: THREAD_ROOT }),
        message('r2', 1, { message: 'tweede antwoord', is_root: false, root_id: THREAD_ROOT }),
      ],
      current_user: currentUser,
    };
    return route.fulfill({ json });
  });
}

function post(page: Page, id: string): Locator {
  return page.locator(`li[data-post-id="${id}"]`);
}

/** The element's top once it held still for 15 frames: the page corrects its
 *  scroll position for ten frames after a change. */
function settledTop(locator: Locator): Promise<number> {
  return locator.evaluate((el) => new Promise<number>((resolve) => {
    let top = el.getBoundingClientRect().top;
    let still = 0;
    const sample = (): void => {
      const now = el.getBoundingClientRect().top;
      still = now === top ? still + 1 : 0;
      top = now;
      if (still >= 15) resolve(top);
      else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }));
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test.beforeEach(async ({ page }) => {
    await stubMattermost(page);
    await login(page);
  });

  test('a channel picked from the list opens at its newest message', async ({ page }) => {
    await stubChannel(page);
    await page.goto('/kanalen');
    await page.getByRole('link', { name: 'Digitale Overheid' }).tap();
    await page.getByRole('link', { name: /algemeen/ }).tap();

    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-1$/);
    await expect(page.getByRole('heading', { level: 1, name: 'algemeen', exact: true })).toBeVisible();
    // The name stays out of the tab, and with it out of the browser history.
    await expect(page).toHaveTitle('Kanaal - Waggle');
    await expect(page.locator('nldd-title').getByText('Digitale Overheid', { exact: true })).toBeVisible();

    await expect(page.locator('li[data-post-id]')).toHaveCount(PAGE_SIZE);
    await settledTop(post(page, 'm45'));
    await expect(post(page, 'm45')).toBeInViewport({ ratio: 1 });
    const oldest = await post(page, 'm16').boundingBox();
    expect(oldest!.y + oldest!.height).toBeLessThan(0);
  });

  test('back to a channel opens it at its newest message again, in one move', async ({ page }) => {
    await stubChannel(page);
    await page.goto('/kanalen/a1/ch-1');
    await settledTop(post(page, 'm45'));
    // Reading back, then away with a shortcut and back.
    await scrollPageTo(page, Math.round((await scrollTop(page)) / 2));
    expect(await scrollTop(page)).toBeGreaterThan(200);
    await page.keyboard.press('g');
    await page.keyboard.press('l');
    await expect(page).toHaveURL(/\/leeslijst$/);

    await page.evaluate(() => {
      const trace: number[] = [];
      (window as unknown as { scrollTrace: number[] }).scrollTrace = trace;
      const sample = (): void => {
        trace.push(window.scrollY);
        if (trace.length < 60) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
      history.back();
    });
    const read = () => page.evaluate(() => (window as unknown as { scrollTrace: number[] }).scrollTrace);
    await expect.poll(async () => (await read()).length).toBe(60);
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-1$/);

    // Down to the newest message and never back up: the page places itself.
    const trace = await read();
    const drops = trace.filter((y, i) => i > 0 && y < trace[i - 1]! - 100);
    expect(drops).toEqual([]);
    await expect(post(page, 'm45')).toBeInViewport({ ratio: 1 });
  });

  test('the way to another channel stays in view, and comes over the page', async ({ page }) => {
    await stubChannel(page);
    await page.goto('/kanalen/a1/ch-1');
    await settledTop(post(page, 'm45'));

    const channels = page.getByRole('button', { name: 'Kanalen tonen' });
    await expect(channels).toBeInViewport({ ratio: 1 });
    await expect(page.locator('nldd-top-title-bar').getByText('algemeen', { exact: true })).toBeInViewport();
    // One heading for a screen reader, whichever of the two is drawn.
    await expect(page.getByRole('heading', { name: 'algemeen', exact: true })).toHaveCount(1);

    const before = await scrollTop(page);
    await channels.tap();
    await expect(sheet(page).getByRole('link', { name: /algemeen/ })).toHaveAttribute('aria-current', 'page');
    // A list that ends before the sheet does, where the page would scroll on.
    for (const y of [400, 20]) {
      await page.mouse.move(195, y);
      for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -900);
    }
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    expect(await scrollTop(page)).toBe(before);
  });

  test('an attachment passes under the bar', async ({ page }) => {
    await stubChannel(page, algemeen, channelMessages().map((m) => ({
      ...m,
      attachments: [{ id: `f-${m.post_id}`, name: 'verslag.pdf', kind: 'pdf', mime_type: 'application/pdf', size: 1024 }],
    })));
    await page.goto('/kanalen/a1/ch-1');
    const file = post(page, 'm30').locator('nldd-button').filter({ hasText: 'verslag.pdf' });
    await settledTop(post(page, 'm45'));

    const bar = (await page.locator('nldd-top-title-bar').boundingBox())!;
    const y = bar.y + bar.height / 2;
    await file.evaluate((el, at) => {
      const box = el.getBoundingClientRect();
      window.scrollBy({ top: box.top + box.height / 2 - at, behavior: 'instant' });
    }, y);
    const x = (await file.boundingBox())!.x + 4;
    const onTop = await page.evaluate(
      ([px, py]) => document.elementFromPoint(px, py)?.closest('li')?.dataset.postId ?? 'bar',
      [x, y] as const,
    );
    expect(onTop).toBe('bar');
  });

  test('earlier messages land above the one the reader was at', async ({ page }) => {
    await stubChannel(page);
    await page.goto('/kanalen/a1/ch-1');
    const first = post(page, 'm16');
    await settledTop(first);

    const button = page.getByTestId('earlier-messages');
    await expect(button.getByRole('button', { name: 'Toon eerdere berichten' })).toBeVisible();
    await button.scrollIntoViewIfNeeded();
    const before = await settledTop(first);

    const requested = page.waitForRequest((r) => r.url().includes('before_id='));
    await button.tap();
    const url = new URL((await requested).url());
    expect(url.pathname).toBe('/api/mm/channels/ch-1/posts');
    expect(url.searchParams.get('before_id')).toBe('m16');
    expect(url.searchParams.get('account_id')).toBe('a1');

    await expect(page.locator('li[data-post-id]')).toHaveCount(CHANNEL_SIZE);
    const ids = await page.locator('li[data-post-id]').evaluateAll((els) =>
      els.map((el) => el.getAttribute('data-post-id')),
    );
    expect(ids).toEqual(channelMessages().map((m) => m.post_id));
    expect(Math.abs(await settledTop(first) - before)).toBeLessThanOrEqual(2);

    await expect(button).toHaveCount(0);
    await expect(page.getByTestId('channel-start')).toHaveText('Hier begint het kanaal.');
  });

  test('a thread unfolds its replies and folds them again', async ({ page }) => {
    await stubChannel(page);
    await page.goto('/kanalen/a1/ch-1');

    const block = page.getByTestId('thread-block');
    await expect(block).toHaveCount(1);
    await expect(block.locator(`li[data-post-id="${THREAD_ROOT}"]`)).toBeVisible();
    const replies = block.locator('li[data-indented="true"]');
    await expect(replies).toHaveCount(0);

    const toggle = block.getByTestId('thread-footer-toggle');
    await expect(toggle).toHaveText('Toon 2 antwoorden');
    const requested = page.waitForRequest((r) => r.url().includes('/api/mm/unread/threads/'));
    await toggle.tap();
    const url = new URL((await requested).url());
    expect(url.pathname).toBe(`/api/mm/unread/threads/${THREAD_ROOT}/posts`);
    expect(url.searchParams.get('account_id')).toBe('a1');
    expect(url.searchParams.get('channel_id')).toBe('ch-1');

    await expect(replies).toHaveCount(2);
    await expect(replies.nth(0)).toContainText('eerste antwoord');
    await expect(replies.nth(1)).toContainText('tweede antwoord');

    await expect(toggle).toHaveText('Verberg antwoorden');
    await toggle.tap();
    await expect(replies).toHaveCount(0);
    await expect(toggle).toHaveText('Toon 2 antwoorden');
  });

  test('looking through a channel marks nothing read', async ({ page }) => {
    await stubChannel(page);
    await page.goto('/kanalen');
    const seen: { method: string; path: string }[] = [];
    page.on('request', (r) => seen.push({ method: r.method(), path: new URL(r.url()).pathname }));

    await page.getByRole('link', { name: 'Digitale Overheid' }).tap();
    await page.getByRole('link', { name: /algemeen/ }).tap();
    await settledTop(post(page, 'm45'));
    await page.getByTestId('thread-footer-toggle').tap();
    await expect(page.getByText('tweede antwoord')).toBeVisible();
    await page.getByTestId('earlier-messages').tap();
    await expect(page.getByTestId('channel-start')).toBeVisible();
    // Leaving is part of the visit: a write on unmount would count too.
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: 'Digitale Overheid' })).toBeVisible();

    const get = (path: string) => seen.filter((r) => r.method === 'GET' && r.path === path).length;
    expect(get('/api/mm/channels/ch-1/posts')).toBeGreaterThanOrEqual(2);
    expect(get(`/api/mm/unread/threads/${THREAD_ROOT}/posts`)).toBeGreaterThanOrEqual(1);
    // Nothing but reads. The one write that may pass is the app's own: a new
    // user's release-notes watermark, seeded on any page.
    expect(seen.filter((r) => r.method !== 'GET' && r.path !== '/api/settings')).toEqual([]);
    expect(seen.filter((r) => /\/read(-all)?$/.test(r.path))).toEqual([]);
  });

  test('"Alles gelezen" marks the channel and its threads read, and goes', async ({ page }) => {
    await stubChannel(page);
    const lastActivity = Date.now();
    const writes: { path: string; body: unknown }[] = [];
    let release = (): void => {};
    const messagesDrawn = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/mm/unread?*', async (route) => {
      await messagesDrawn;
      const row = {
        channel_id: 'ch-1',
        channel_type: 'O',
        display_name: 'algemeen',
        participant_ids: [],
        team_id: 't1',
        team_display_name: 'Digitale Overheid',
        team_name: 'rijk',
        unread_count: 4,
        mention_count: 0,
        muted: false,
        auto_follow_threads: false,
        threads: [{ id: THREAD_ROOT }],
        priority: 'top',
        priority_source: 'default',
        last_activity_at: lastActivity,
      };
      await route.fulfill({ json: { items: writes.length === 2 ? [] : [row] } });
    });
    await page.route('**/api/mm/unread/**/read*', async (route) => {
      const path = new URL(route.request().url()).pathname;
      writes.push({ path, body: route.request().postDataJSON() });
      await route.fulfill({ json: { channel_id: 'ch-1', previous_last_viewed_at: 0 } });
    });
    await page.goto('/kanalen/a1/ch-1');
    await settledTop(post(page, 'm45'));
    const composer = page.getByTestId('channel-compose');
    await expect(composer).toBeInViewport({ ratio: 1 });

    release();
    const button = page.getByRole('button', { name: 'Alles gelezen' });
    await expect(button).toBeVisible();
    await settledTop(composer);
    await expect(composer).toBeInViewport({ ratio: 1 });

    await button.tap();
    await expect(button).toHaveCount(0);
    expect(writes).toEqual([
      { path: '/api/mm/unread/channels/ch-1/read-all', body: { account_id: 'a1' } },
      {
        path: `/api/mm/unread/threads/${THREAD_ROOT}/read`,
        body: { account_id: 'a1', channel_id: 'ch-1', timestamp: lastActivity },
      },
    ]);
  });

  test('long names and long words do not make the page scroll sideways', async ({ page }) => {
    const longName = 'Interbestuurlijke-samenwerkingsovereenkomsten-en-verantwoordingsrapportages';
    const longWord = 'aansprakelijkheidswaardevaststellingsveranderingen'.repeat(4);
    const messages = channelMessages();
    messages.at(-1)!.message = longWord;
    await stubChannel(page, { ...algemeen, display_name: longName }, messages);
    await page.goto('/kanalen/a1/ch-1');

    await expect(page.getByRole('heading', { level: 1, name: longName })).toBeVisible();
    await expect(page.getByText(longWord)).toBeVisible();
    await settledTop(post(page, 'm45'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test('a message typed on the page goes to this channel and shows up in it', async ({ page }) => {
    const messages = channelMessages();
    await stubChannel(page, algemeen, messages);
    let sent: Record<string, unknown> | null = null;
    await page.route('**/api/messages', (route) => {
      sent = route.request().postDataJSON();
      messages.push(message('m46', 0, { message: 'Tot morgen', author_id: 'me' }));
      return route.fulfill({ status: 201, json: { post_id: 'm46', channel_id: 'ch-1' } });
    });
    await page.goto('/kanalen/a1/ch-1');
    await settledTop(post(page, 'm45'));

    const composer = page.getByTestId('channel-compose');
    const editor = composer.locator('waggle-text-editor .cm-content');
    await expect(editor).toHaveAccessibleName('Bericht in kanaal algemeen · Digitale Overheid');
    // The page is the destination: there is no recipient to pick.
    await expect(page.getByTestId('target-chip')).toHaveCount(0);

    await editor.fill('Tot morgen');
    await composer.getByRole('button', { name: 'Verzend', exact: true }).tap();

    await expect.poll(() => sent, { timeout: 15_000 }).not.toBeNull();
    expect(sent).toMatchObject({ account_id: 'a1', channel_id: 'ch-1', content: 'Tot morgen' });
    await expect(post(page, 'm46')).toContainText('Tot morgen');
    // The composer starts over instead of showing what was just sent.
    await expect(composer.getByText('Tot morgen')).toHaveCount(0);
    await expect(composer.getByRole('button', { name: 'Verzend', exact: true })).toBeVisible();
  });

  test('sending from the keyboard leaves the writer in the field', async ({ page }) => {
    const messages = channelMessages();
    await stubChannel(page, algemeen, messages);
    await page.route('**/api/messages', (route) => {
      messages.push(message('m46', 0, { message: 'Tot morgen', author_id: 'me' }));
      return route.fulfill({ status: 201, json: { post_id: 'm46', channel_id: 'ch-1' } });
    });
    await page.goto('/kanalen/a1/ch-1');
    await settledTop(post(page, 'm45'));

    const editor = page.getByTestId('channel-compose').locator('waggle-text-editor .cm-content');
    await editor.fill('Tot morgen');
    await editor.press('ControlOrMeta+Enter');
    await expect(post(page, 'm46')).toContainText('Tot morgen', { timeout: 15_000 });

    // Typed on the page instead, "g k" is the shortcut that leaves it.
    await expect(editor).toBeFocused();
    await page.keyboard.type('gk');
    await expect(editor).toHaveText('gk');
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-1$/);
  });

  // The text is in this browser's copy until the request settles: shown again
  // it would read as unsent, and stay there after it had gone out.
  test('coming back while a message is going out does not offer it again', async ({ page }) => {
    const messages = channelMessages();
    await stubChannel(page, algemeen, messages);
    let posts = 0;
    await page.route('**/api/messages', (route) => {
      posts += 1;
      messages.push(message('m46', 0, { message: 'Tot morgen', author_id: 'me' }));
      return route.fulfill({ status: 201, json: { post_id: 'm46', channel_id: 'ch-1' } });
    });
    await page.goto('/kanalen');
    await page.getByRole('link', { name: 'Digitale Overheid' }).tap();
    await page.getByRole('link', { name: /algemeen/ }).tap();
    const composer = page.getByTestId('channel-compose');
    await composer.locator('waggle-text-editor .cm-content').fill('Tot morgen');
    await composer.getByRole('button', { name: 'Verzend', exact: true }).tap();

    // Away and back inside the undo window.
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: 'Digitale Overheid' })).toBeVisible();
    await page.goForward();
    await expect(page.getByTestId('channel-sending')).toBeAttached();
    await expect(composer).toHaveCount(0);

    await expect(post(page, 'm46')).toContainText('Tot morgen', { timeout: 15_000 });
    await expect(composer.getByRole('button', { name: 'Verzend', exact: true })).toBeVisible();
    await expect(composer.getByText('Tot morgen')).toHaveCount(0);
    expect(posts).toBe(1);
  });

  test('what is typed survives a reload, in this browser only', async ({ page }) => {
    await stubChannel(page);
    await page.goto('/kanalen/a1/ch-1');
    const writes: string[] = [];
    page.on('request', (r) => {
      if (r.method() !== 'GET') writes.push(new URL(r.url()).pathname);
    });

    const editor = page.getByTestId('channel-compose').locator('waggle-text-editor .cm-content');
    await editor.fill('Nog niet af');
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('waggle:draft:reply:channel:a1:ch-1')))
      .toContain('Nog niet af');
    // No concept is stored on the server for it.
    expect(writes.filter((path) => /draft/.test(path))).toEqual([]);

    await page.reload();
    await expect(editor).toHaveText('Nog niet af');
  });

  test('an unknown channel says so and leads back to the list', async ({ page }) => {
    await page.route('**/api/mm/channels/weg/posts?*', (route) =>
      route.fulfill({ status: 404, json: { detail: 'channel not found' } }),
    );
    await page.goto('/kanalen/a1/weg');

    await expect(page.getByText('Dit kanaal of gesprek is niet gevonden.')).toBeVisible();
    await page.getByRole('button', { name: 'Alle kanalen' }).tap();
    await expect(page).toHaveURL(/\/kanalen$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Kanalen' })).toBeVisible();
  });

  test('a direct message is introduced as a conversation', async ({ page }) => {
    await stubChannel(page, noor, [message('d1', 10), message('d2', 5)]);
    await page.goto('/kanalen/a1/dm-1');

    await expect(page.getByRole('heading', { level: 1, name: 'Noor Bakker' })).toBeVisible();
    await expect(page.locator('nldd-title').getByText('Direct bericht', { exact: true })).toBeVisible();
    await expect(page.getByTestId('channel-start')).toHaveText('Hier begint het gesprek.');
    await expect(page.getByTestId('earlier-messages')).toHaveCount(0);
  });
});

const HISTORY_SIZE = 200;

/** A Mattermost id: `bericht` in the address takes nothing else. */
function hid(n: number): string {
  return `h${String(n).padStart(25, '0')}`;
}

/** h1 (oldest) to h200 (newest): long enough to open in the middle of. */
function longChannel(): ThreadMessage[] {
  return Array.from({ length: HISTORY_SIZE }, (_, i) =>
    message(hid(i + 1), (HISTORY_SIZE - i) * 10),
  );
}

function span(from: number, to: number): string[] {
  return Array.from({ length: to - from + 1 }, (_, i) => hid(from + i));
}

function drawnIds(page: Page): Promise<(string | null)[]> {
  return page.locator('li[data-post-id]').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-post-id')),
  );
}

/** Every look at the channel's messages, by what it asked for. */
function channelRequests(page: Page): string[] {
  const asked: string[] = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname !== '/api/mm/channels/ch-1/posts') return;
    url.searchParams.delete('account_id');
    asked.push(url.searchParams.toString() || 'newest');
  });
  return asked;
}

test.describe('opened at a message, on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test.beforeEach(async ({ page }) => {
    await stubMattermost(page);
    await login(page);
  });

  test('the channel opens around that message, framed, and not at its end', async ({ page }) => {
    await stubChannel(page, algemeen, longChannel());
    const asked = channelRequests(page);
    await page.goto(`/kanalen/a1/ch-1?bericht=${hid(100)}`);

    const hit = post(page, hid(100));
    await settledTop(hit);
    await expect(page).toHaveURL(new RegExp(`/kanalen/a1/ch-1\\?bericht=${hid(100)}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'algemeen', exact: true })).toBeVisible();
    expect(await drawnIds(page)).toEqual(span(70, 130));

    await expect(hit).toBeInViewport({ ratio: 1 });
    const box = (await hit.boundingBox())!;
    expect(Math.abs(box.y + box.height / 2 - 844 / 2)).toBeLessThan(100);
    await expect(post(page, hid(70))).not.toBeInViewport();
    await expect(post(page, hid(130))).not.toBeInViewport();

    // Framed and current, as a card frames the message it saved.
    await expect(hit).toHaveAttribute('data-saved', 'true');
    await expect(hit).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('li[data-saved="true"]')).toHaveCount(1);
    // Reading goes on from there, for a screen reader too.
    await expect(hit).toBeFocused();

    // A window into history: both ways on request, nothing to write in, and
    // the newest page is never asked for.
    await expect(page.getByTestId('earlier-messages')).toHaveCount(1);
    await expect(page.getByTestId('later-messages')).toHaveCount(1);
    await expect(page.getByTestId('channel-compose')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Naar de nieuwste berichten' })).toHaveAttribute(
      'href',
      '/kanalen/a1/ch-1',
    );
    expect(asked).toEqual([`around_id=${hid(100)}`]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test('later messages land under the reader, who stays where they were', async ({ page }) => {
    await stubChannel(page, algemeen, longChannel());
    const asked = channelRequests(page);
    await page.goto(`/kanalen/a1/ch-1?bericht=${hid(100)}`);
    await settledTop(post(page, hid(100)));

    const later = page.getByTestId('later-messages');
    await expect(later.getByRole('button', { name: 'Toon latere berichten' })).toBeVisible();
    await later.scrollIntoViewIfNeeded();
    const last = post(page, hid(130));
    const before = await settledTop(last);

    await later.tap();
    await expect(page.locator('li[data-post-id]')).toHaveCount(91);
    expect(await drawnIds(page)).toEqual(span(70, 160));
    expect(asked).toEqual([`around_id=${hid(100)}`, `after_id=${hid(130)}`]);

    // Not thrown to the end of what just arrived.
    expect(Math.abs(await settledTop(last) - before)).toBeLessThanOrEqual(2);
    await expect(post(page, hid(160))).not.toBeInViewport();
    // Still a window: the channel goes on after h160.
    await expect(later).toHaveCount(1);
    await expect(page.getByTestId('channel-compose')).toHaveCount(0);
    await expect(page.locator('li[data-saved="true"]')).toHaveCount(1);
  });

  test('earlier messages still land above the reader', async ({ page }) => {
    await stubChannel(page, algemeen, longChannel());
    await page.goto(`/kanalen/a1/ch-1?bericht=${hid(100)}`);
    await settledTop(post(page, hid(100)));

    const earlier = page.getByTestId('earlier-messages');
    await earlier.scrollIntoViewIfNeeded();
    const first = post(page, hid(70));
    const before = await settledTop(first);

    const requested = page.waitForRequest((r) => r.url().includes('before_id='));
    await earlier.tap();
    expect(new URL((await requested).url()).searchParams.get('before_id')).toBe(hid(70));

    await expect(page.locator('li[data-post-id]')).toHaveCount(91);
    expect(await drawnIds(page)).toEqual(span(40, 130));
    expect(Math.abs(await settledTop(first) - before)).toBeLessThanOrEqual(2);
    await expect(page.getByTestId('later-messages')).toHaveCount(1);
  });

  test('paged forward to the end it becomes the channel page', async ({ page }) => {
    const messages = longChannel();
    await stubChannel(page, algemeen, messages);
    const asked = channelRequests(page);
    await page.goto(`/kanalen/a1/ch-1?bericht=${hid(150)}`);
    await settledTop(post(page, hid(150)));
    expect(await drawnIds(page)).toEqual(span(120, 180));

    const later = page.getByTestId('later-messages');
    await later.scrollIntoViewIfNeeded();
    const last = post(page, hid(180));
    const before = await settledTop(last);
    await later.tap();

    // The last page takes the button and the link away and brings the
    // composer. From here the newest page is asked for, as on any visit.
    await expect(later).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Naar de nieuwste berichten' })).toHaveCount(0);
    await expect(page.getByTestId('channel-compose')).toHaveCount(1);
    await expect.poll(() => asked).toEqual([`around_id=${hid(150)}`, `after_id=${hid(180)}`, 'newest']);
    expect(await drawnIds(page)).toEqual(span(120, 200));
    expect(Math.abs(await settledTop(last) - before)).toBeLessThanOrEqual(2);

    // And it follows the channel: a message sent from here shows up.
    await page.route('**/api/messages', (route) => {
      messages.push(message('m-new', 0, { message: 'Gevonden, dank', author_id: 'me' }));
      return route.fulfill({ status: 201, json: { post_id: 'm-new', channel_id: 'ch-1' } });
    });
    const composer = page.getByTestId('channel-compose');
    await composer.locator('waggle-text-editor .cm-content').fill('Gevonden, dank');
    await composer.getByRole('button', { name: 'Verzend', exact: true }).tap();
    await expect(post(page, 'm-new')).toContainText('Gevonden, dank', { timeout: 15_000 });
    await expect(post(page, hid(150))).toHaveAttribute('data-saved', 'true');
  });

  test('a recent message opens in the channel page itself', async ({ page }) => {
    await stubChannel(page, algemeen, longChannel());
    const asked = channelRequests(page);
    await page.goto(`/kanalen/a1/ch-1?bericht=${hid(190)}`);

    const hit = post(page, hid(190));
    await settledTop(hit);
    await expect(hit).toBeInViewport({ ratio: 1 });
    await expect(hit).toHaveAttribute('data-saved', 'true');
    expect(await drawnIds(page)).toEqual(span(160, 200));

    await expect(page.getByTestId('later-messages')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Naar de nieuwste berichten' })).toHaveCount(0);
    await expect(page.getByTestId('channel-compose')).toHaveCount(1);
    await expect.poll(() => asked).toEqual([`around_id=${hid(190)}`, 'newest']);
  });

  test('"Naar de nieuwste berichten" leaves the message for the end of the channel', async ({ page }) => {
    await stubChannel(page, algemeen, longChannel());
    await page.goto(`/kanalen/a1/ch-1?bericht=${hid(100)}`);
    await settledTop(post(page, hid(100)));
    // Survives only if the link is followed in place, not by loading the page.
    await page.evaluate(() => {
      (window as Window & { __samePage?: boolean }).__samePage = true;
    });

    const link = page.getByRole('link', { name: 'Naar de nieuwste berichten' });
    await link.scrollIntoViewIfNeeded();
    await link.tap();

    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-1$/);
    const newest = post(page, hid(200));
    await settledTop(newest);
    await expect(newest).toBeInViewport({ ratio: 1 });
    expect(await drawnIds(page)).toEqual(span(171, 200));
    await expect(page.locator('li[data-saved="true"]')).toHaveCount(0);
    await expect(page.getByTestId('channel-compose')).toHaveCount(1);
    expect(
      await page.evaluate(() => (window as Window & { __samePage?: boolean }).__samePage),
    ).toBe(true);

    // The message is one step back.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`\\?bericht=${hid(100)}$`));
    await expect(post(page, hid(100))).toHaveAttribute('data-saved', 'true');
  });

  test('a reply opens inside its thread, under the message it answers', async ({ page }) => {
    const ROOT = hid(100);
    const REPLY = `r${'0'.repeat(24)}7`;
    const messages = longChannel();
    messages[99] = message(ROOT, 1000, {
      reply_count: 2,
      last_reply_at: new Date(Date.now() - 60_000).toISOString(),
      is_following: false,
    });
    await stubChannel(page, algemeen, messages);
    // Under collapsed threads the endpoint answers a reply with the window
    // around its thread's own message, and names that one.
    await page.route('**/api/mm/channels/ch-1/posts?*', (route) => {
      if (new URL(route.request().url()).searchParams.get('around_id') !== REPLY) {
        return route.fallback();
      }
      const json: ChannelPostsResponse = {
        channel: algemeen,
        messages: messages.slice(69, 130),
        has_earlier: true,
        has_later: true,
        anchor_post_id: ROOT,
        collapsed_threads: true,
        current_user: currentUser,
      };
      return route.fulfill({ json });
    });
    await page.route(`**/api/mm/unread/threads/${ROOT}/posts?*`, (route) => {
      const json: ThreadPostsResponse = {
        thread_id: ROOT,
        channel_id: 'ch-1',
        unread_post_ids: [],
        messages: [
          messages[99]!,
          message(`r${'0'.repeat(24)}6`, 900, { message: 'eerste antwoord', is_root: false, root_id: ROOT }),
          message(REPLY, 800, { message: 'het gezochte antwoord', is_root: false, root_id: ROOT }),
        ],
        current_user: currentUser,
      };
      return route.fulfill({ json });
    });
    const asked = channelRequests(page);
    await page.goto(`/kanalen/a1/ch-1?bericht=${REPLY}`);

    const reply = post(page, REPLY);
    await expect(reply).toContainText('het gezochte antwoord');
    await settledTop(reply);
    await expect(reply).toBeInViewport({ ratio: 1 });
    await expect(reply).toHaveAttribute('data-saved', 'true');
    await expect(reply).toHaveAttribute('data-indented', 'true');
    await expect(page.locator('li[data-saved="true"]')).toHaveCount(1);
    await expect(reply).toBeFocused();

    const block = page.getByTestId('thread-block');
    await expect(block).toHaveCount(1);
    await expect(block.locator(`li[data-post-id="${ROOT}"]`)).toBeVisible();
    await expect(block.getByTestId('thread-footer-toggle')).toHaveText('Verberg antwoorden');
    expect(asked).toEqual([`around_id=${REPLY}`]);
  });

  test('a message that is gone says so and gives the channel instead', async ({ page }) => {
    await stubChannel(page, algemeen, longChannel());
    await page.goto('/kanalen');
    const gone = `x${'0'.repeat(25)}`;
    await page.goto(`/kanalen/a1/ch-1?bericht=${gone}`);

    await expect(page.getByText('Dit bericht is niet gevonden.')).toBeVisible();
    await expect(page.getByText('Het is verwijderd, of het staat niet in dit kanaal.')).toBeVisible();
    await expect(page.locator('li[data-post-id]')).toHaveCount(0);

    await page.getByRole('button', { name: 'Toon het kanaal' }).tap();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-1$/);
    await settledTop(post(page, hid(200)));
    await expect(post(page, hid(200))).toBeInViewport({ ratio: 1 });

    // The dead address is not kept: back goes to where the reader came from.
    await page.goBack();
    await expect(page).toHaveURL(/\/kanalen$/);
  });

  for (const [label, value] of [
    ['too short to be a message id', 'kort'],
    ['in capitals', hid(100).toUpperCase()],
    ['markup', '%3Cscript%3Ealert(1)%3C%2Fscript%3E'],
    ['given twice', `${hid(90)}&bericht=${hid(100)}`],
  ] as const) {
    test(`a "bericht" that is ${label} is ignored: the channel opens at its end`, async ({ page }) => {
      await stubChannel(page, algemeen, longChannel());
      const asked = channelRequests(page);
      await page.goto(`/kanalen/a1/ch-1?bericht=${value}`);

      const newest = post(page, hid(200));
      await settledTop(newest);
      await expect(newest).toBeInViewport({ ratio: 1 });
      await expect(page.locator('li[data-saved="true"]')).toHaveCount(0);
      await expect(page.getByTestId('channel-compose')).toHaveCount(1);
      expect(asked.every((query) => query === 'newest')).toBe(true);
      expect(asked.length).toBeGreaterThanOrEqual(1);
    });
  }

  test('looking at a message through its channel marks nothing read', async ({ page }) => {
    await stubChannel(page, algemeen, longChannel());
    await page.goto('/kanalen');
    const seen: { method: string; path: string }[] = [];
    page.on('request', (r) => seen.push({ method: r.method(), path: new URL(r.url()).pathname }));

    await page.goto(`/kanalen/a1/ch-1?bericht=${hid(100)}`);
    await settledTop(post(page, hid(100)));
    await page.getByTestId('later-messages').tap();
    await expect(page.locator('li[data-post-id]')).toHaveCount(91);
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: 'Kanalen' })).toBeVisible();

    expect(seen.filter((r) => r.path === '/api/mm/channels/ch-1/posts').length).toBeGreaterThanOrEqual(2);
    expect(seen.filter((r) => r.method !== 'GET' && r.path !== '/api/settings')).toEqual([]);
    expect(seen.filter((r) => /\/read(-all)?$/.test(r.path))).toEqual([]);
  });
});

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('focus going up the page does not end up behind the bar', async ({ page }) => {
    await stubMattermost(page);
    await login(page);
    await stubChannel(page);
    await page.goto('/kanalen/a1/ch-1');
    await settledTop(post(page, 'm45'));

    const focusTop = (): Promise<number> =>
      page.evaluate(() => {
        let el = document.activeElement;
        while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
        return el!.getBoundingClientRect().top;
      });
    // A message in the middle, so there is room to scroll either way.
    await post(page, 'm25').getByRole('button').last().focus();
    await page.keyboard.press('Shift+Tab');
    const target = await focusTop();
    await page.keyboard.press('Tab');
    // Behind the bar, yet inside the window: the browser sees no reason to scroll.
    await scrollPageBy(page, target - 8);
    const bar = (await mainPage(page).locator('nldd-top-title-bar').boundingBox())!;
    expect(await focusTop()).toBeLessThan(bar.y + bar.height + 200);

    await page.keyboard.press('Shift+Tab');
    await expect.poll(focusTop).toBeGreaterThanOrEqual(bar.y + bar.height);
  });

  // "Toon latere berichten" moves down, or goes: a keyboard left on it would
  // have the thirty new messages behind it.
  test('the keyboard goes on from the first later message', async ({ page }) => {
    await stubMattermost(page);
    await login(page);
    await stubChannel(page, algemeen, longChannel());
    await page.goto(`/kanalen/a1/ch-1?bericht=${hid(100)}`);
    await settledTop(post(page, hid(100)));
    await expect(post(page, hid(100))).toBeInViewport({ ratio: 1 });

    const later = page.getByTestId('later-messages').getByRole('button');
    await later.focus();
    const last = post(page, hid(130));
    const before = await settledTop(last);
    await page.keyboard.press('Enter');

    await expect(page.locator('li[data-post-id]')).toHaveCount(91);
    await expect(post(page, hid(131))).toBeFocused();
    expect(Math.abs(await settledTop(last) - before)).toBeLessThanOrEqual(2);
  });

  test('the title, its sub-label, the messages and the composer share one column', async ({ page }) => {
    await stubMattermost(page);
    await login(page);
    await stubChannel(page);
    await page.goto('/kanalen/a1/ch-1');
    await settledTop(post(page, 'm45'));

    const left = async (locator: Locator): Promise<number> => Math.round((await locator.boundingBox())!.x);
    const column = await left(post(page, 'm45'));
    // Well inside the window: a column that lost its auto margins sits at 0.
    expect(column).toBeGreaterThan(200);
    expect(await left(page.getByRole('heading', { level: 1, name: 'algemeen', exact: true }))).toBe(column);
    expect(await left(mainPage(page).locator('nldd-title').getByText('Digitale Overheid', { exact: true }))).toBe(column);
    expect(await left(page.getByTestId('channel-compose'))).toBe(column);
  });
});
