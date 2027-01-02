import { defineComponent, h } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChannelPostsResponse, ThreadMessage } from '../types/api';
import { ApiError, api } from './client';
import { anchorFromQuery, channelQk, pollAfter, useChannelHistory } from './channels';
import { unreadQk } from './unread';

vi.mock('./client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./client')>()),
  api: { get: vi.fn() },
}));

const get = vi.mocked(api.get);

const START = Date.parse('2026-12-01T09:00:00Z');

function msg(n: number): ThreadMessage {
  return {
    post_id: `p${n}`,
    message: `bericht ${n}`,
    author_id: 'u1',
    author_username: 'sam',
    author_display_name: 'Sam Jansen',
    author_avatar_version: 0,
    posted_at: new Date(START + n * 60_000).toISOString(),
    is_root: false,
    is_saved: false,
    attachments: [],
    reactions: [],
    reply_count: 0,
  };
}

function page(from: number, to: number, hasEarlier: boolean): ChannelPostsResponse {
  return {
    channel: {
      channel_id: 'c1',
      channel_type: 'O',
      display_name: 'Algemeen',
      participant_ids: [],
      team_id: 't1',
      team_display_name: 'Rijk',
      team_name: 'rijk',
    },
    messages: Array.from({ length: to - from + 1 }, (_, i) => msg(from + i)),
    has_earlier: hasEarlier,
    collapsed_threads: true,
    current_user: { user_id: 'me', username: 'ik', display_name: 'Ik', mine: true, avatar_version: 0 },
  };
}

/** The pages by what the request asked for. */
function serve(pages: {
  latest: ChannelPostsResponse | Error;
  wide?: ChannelPostsResponse | Error;
  before?: Record<string, ChannelPostsResponse | Error>;
}): void {
  get.mockImplementation((url: string) => {
    const params = new URL(url, 'http://waggle.test').searchParams;
    const beforeId = params.get('before_id');
    let answer: ChannelPostsResponse | Error | undefined = pages.latest;
    if (beforeId) answer = pages.before?.[beforeId];
    else if (params.get('limit')) answer = pages.wide;
    if (!answer) return Promise.reject(new Error(`unexpected request ${url}`));
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  });
}

function urls(): string[] {
  return get.mock.calls.map(([url]) => url);
}

describe('useChannelHistory', () => {
  let qc: QueryClient;

  function start() {
    let result!: ReturnType<typeof useChannelHistory>;
    const Harness = defineComponent({
      setup() {
        result = useChannelHistory('acc-1', 'c1');
        return () => h('div');
      },
    });
    mount(Harness, { global: { plugins: [[VueQueryPlugin, { queryClient: qc }]] } });
    return result;
  }

  function ids(history: ReturnType<typeof useChannelHistory>): string[] {
    return history.messages.value.map((m) => m.post_id);
  }

  async function refresh(): Promise<void> {
    await qc.invalidateQueries({ queryKey: channelQk.history('acc-1', 'c1') });
    await flushPromises();
  }

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
    get.mockReset();
  });

  it('loads the newest page with the channel it belongs to', async () => {
    serve({ latest: page(31, 60, true) });
    const history = start();
    expect(history.isLoading.value).toBe(true);
    await flushPromises();

    // A 401 here is a dead Mattermost token, not an ended Waggle session.
    expect(get.mock.calls).toEqual([
      ['/api/mm/channels/c1/posts?account_id=acc-1', { skipAuthRedirect: true }],
    ]);
    expect(ids(history)).toEqual(page(31, 60, true).messages.map((m) => m.post_id));
    expect(history.hasEarlier.value).toBe(true);
    expect(history.channel.value?.display_name).toBe('Algemeen');
    expect(history.collapsedThreads.value).toBe(true);
    expect(history.currentUser.value?.user_id).toBe('me');
    expect(history.isLoading.value).toBe(false);
    expect(history.error.value).toBeNull();
  });

  it('pages back from the oldest message held', async () => {
    serve({ latest: page(31, 60, true), before: { p31: page(1, 30, false) } });
    const history = start();
    await flushPromises();

    const loading = history.loadEarlier();
    expect(history.isLoadingEarlier.value).toBe(true);
    await loading;

    expect(urls().at(-1)).toBe('/api/mm/channels/c1/posts?account_id=acc-1&before_id=p31');
    expect(ids(history)).toHaveLength(60);
    expect(ids(history)[0]).toBe('p1');
    expect(history.hasEarlier.value).toBe(false);
    expect(history.isLoadingEarlier.value).toBe(false);
  });

  it('asks for nothing when the channel does not go back further', async () => {
    serve({ latest: page(1, 5, false) });
    const history = start();
    await flushPromises();
    await history.loadEarlier();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('refuses a second page while the first is on its way', async () => {
    serve({ latest: page(31, 60, true), before: { p31: page(1, 30, false) } });
    const history = start();
    await flushPromises();
    await Promise.all([history.loadEarlier(), history.loadEarlier()]);
    expect(urls().filter((u) => u.includes('before_id'))).toHaveLength(1);
  });

  it('says so when an older page will not load, and tries again on request', async () => {
    serve({ latest: page(31, 60, true), before: { p31: new ApiError(502, null, 'down') } });
    const history = start();
    await flushPromises();
    await history.loadEarlier();

    expect(history.earlierFailed.value).toBe(true);
    expect(ids(history)).toHaveLength(30);
    expect(history.hasEarlier.value).toBe(true);

    serve({ latest: page(31, 60, true), before: { p31: page(1, 30, false) } });
    await history.loadEarlier();
    expect(history.earlierFailed.value).toBe(false);
    expect(ids(history)).toHaveLength(60);
  });

  it('adds new messages on a refresh and keeps the older pages', async () => {
    serve({ latest: page(31, 60, true), before: { p31: page(1, 30, false) } });
    const history = start();
    await flushPromises();
    await history.loadEarlier();

    serve({ latest: page(33, 62, true) });
    await refresh();

    expect(ids(history)).toHaveLength(62);
    expect(ids(history).at(-1)).toBe('p62');
    expect(history.hasEarlier.value).toBe(false);
  });

  // The reply, reaction and follow mutations invalidate the Postvak's channel
  // key. This page hangs under it so it follows them.
  it('refreshes when the Postvak channel key is invalidated', async () => {
    serve({ latest: page(1, 5, false) });
    start();
    await flushPromises();
    await qc.invalidateQueries({ queryKey: unreadQk.channelPosts('acc-1', 'c1') });
    await flushPromises();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('takes one wider look when more arrived than a page holds', async () => {
    serve({ latest: page(1, 30, false) });
    const history = start();
    await flushPromises();

    serve({ latest: page(71, 100, true), wide: page(1, 100, false) });
    await refresh();

    expect(urls().at(-1)).toBe('/api/mm/channels/c1/posts?account_id=acc-1&limit=200');
    expect(ids(history)).toHaveLength(100);
    expect(ids(history)[0]).toBe('p1');
  });

  it('starts over at the newest messages when even the wider look leaves a gap', async () => {
    serve({ latest: page(1, 30, false) });
    const history = start();
    await flushPromises();

    serve({ latest: page(471, 500, true), wide: page(301, 500, true) });
    await refresh();

    expect(ids(history)).toHaveLength(200);
    expect(ids(history)[0]).toBe('p301');
    expect(history.hasEarlier.value).toBe(true);
  });

  it('starts over at the newest page when the wider look fails', async () => {
    serve({ latest: page(1, 30, false) });
    const history = start();
    await flushPromises();

    serve({ latest: page(471, 500, true), wide: new ApiError(502, null, 'down') });
    await refresh();

    expect(ids(history)).toHaveLength(30);
    expect(ids(history)[0]).toBe('p471');
  });

  it('drops an older page that lands after the list started over', async () => {
    let release!: (value: ChannelPostsResponse) => void;
    serve({ latest: page(31, 60, true) });
    const history = start();
    await flushPromises();

    get.mockImplementation((url: string) => {
      if (url.includes('before_id')) {
        return new Promise<ChannelPostsResponse>((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve(url.includes('limit') ? page(301, 500, true) : page(471, 500, true));
    });
    const loading = history.loadEarlier();
    await refresh();
    release(page(1, 30, false));
    await loading;

    expect(ids(history)[0]).toBe('p301');
    expect(history.hasEarlier.value).toBe(true);
    expect(history.isLoadingEarlier.value).toBe(false);
  });

  it('reports why nothing loaded, and does not ask a refusal twice', async () => {
    serve({ latest: new ApiError(404, null, 'niet gevonden') });
    const history = start();
    await flushPromises();

    expect(get).toHaveBeenCalledTimes(1);
    expect(history.error.value).toBeInstanceOf(ApiError);
    expect((history.error.value as ApiError).status).toBe(404);
    expect(history.isLoading.value).toBe(false);
    expect(history.isStale.value).toBe(false);
    expect(ids(history)).toEqual([]);
  });

  it('tries a failing server again before giving up', async () => {
    serve({ latest: new ApiError(502, null, 'down') });
    const history = start();
    await vi.waitFor(() => expect(history.error.value).not.toBeNull());
    expect(get).toHaveBeenCalledTimes(3);
  });

  function blank(response: ChannelPostsResponse): ChannelPostsResponse {
    return {
      ...response,
      channel: { ...response.channel, channel_type: 'O', display_name: '', team_display_name: null },
    };
  }

  // The endpoint answers a failed name lookup with a blank header and the
  // messages: the name already shown must not go with it.
  it('keeps the name when a refresh comes back without one', async () => {
    serve({ latest: page(1, 5, false) });
    const history = start();
    await flushPromises();

    serve({ latest: blank(page(1, 6, false)) });
    await refresh();

    expect(history.channel.value?.display_name).toBe('Algemeen');
    expect(history.channel.value?.team_display_name).toBe('Rijk');
    expect(ids(history)).toHaveLength(6);
  });

  it('takes a blank header when no name was ever known, and the name once it comes', async () => {
    serve({ latest: blank(page(1, 5, false)) });
    const history = start();
    await flushPromises();
    expect(history.channel.value?.display_name).toBe('');

    serve({ latest: page(1, 5, false) });
    await refresh();
    expect(history.channel.value?.display_name).toBe('Algemeen');
  });

  it('keeps what is shown when a refresh fails, and says it is from before', async () => {
    serve({ latest: page(1, 5, false) });
    const history = start();
    await flushPromises();

    serve({ latest: new ApiError(401, null, 'verlopen') });
    await refresh();

    expect(ids(history)).toHaveLength(5);
    expect(history.error.value).toBeNull();
    expect(history.isStale.value).toBe(true);
  });

  it('loads again on request', async () => {
    serve({ latest: new ApiError(404, null, 'niet gevonden') });
    const history = start();
    await flushPromises();

    serve({ latest: page(1, 5, false) });
    await history.refetch();
    await flushPromises();

    expect(history.error.value).toBeNull();
    expect(ids(history)).toHaveLength(5);
  });

  // Without data the query itself goes back to pending and forgets its error.
  it('keeps the reason up while another try is on its way', async () => {
    serve({ latest: new ApiError(502, null, 'down') });
    const history = start();
    await vi.waitFor(() => expect(history.error.value).not.toBeNull());

    let release!: (value: ChannelPostsResponse) => void;
    get.mockImplementation(
      () =>
        new Promise<ChannelPostsResponse>((resolve) => {
          release = resolve;
        }),
    );
    const again = history.refetch();
    await flushPromises();

    expect(history.isFetching.value).toBe(true);
    expect((history.error.value as ApiError).status).toBe(502);
    expect(history.isLoading.value).toBe(false);

    release(page(1, 5, false));
    await again;
    await flushPromises();
    expect(history.error.value).toBeNull();
    expect(ids(history)).toHaveLength(5);
  });

  it('shows the newer reason when the next try fails differently', async () => {
    serve({ latest: new ApiError(502, null, 'down') });
    const history = start();
    await vi.waitFor(() => expect(history.error.value).not.toBeNull());

    serve({ latest: new ApiError(404, null, 'niet gevonden') });
    await history.refetch();
    await flushPromises();
    expect((history.error.value as ApiError).status).toBe(404);
  });
});

describe('useChannelHistory opened at a message', () => {
  let qc: QueryClient;

  type Answer = Promise<ChannelPostsResponse> | undefined;

  /**
   * The endpoint over a channel of p1 (oldest) to p`size`, paging the way the
   * backend does: a page asked for by "before" always says there is more
   * later, one asked for by "after" always says there is more earlier.
   * `intercept` answers a request itself, undefined leaves it to the channel.
   */
  function channel(size: number) {
    const state = { size, intercept: (_params: URLSearchParams): Answer => undefined };
    const n = (id: string) => Number(id.slice(1));
    get.mockImplementation((url: string) => {
      const params = new URL(url, 'http://waggle.test').searchParams;
      const own = state.intercept(params);
      if (own) return own;
      const limit = Number(params.get('limit') ?? 30);
      const around = params.get('around_id');
      const after = params.get('after_id');
      const before = params.get('before_id');
      let from = Math.max(1, state.size - limit + 1);
      let to = state.size;
      if (around) [from, to] = [Math.max(1, n(around) - limit), Math.min(state.size, n(around) + limit)];
      else if (after) [from, to] = [n(after) + 1, Math.min(state.size, n(after) + limit)];
      else if (before) [from, to] = [Math.max(1, n(before) - limit), n(before) - 1];
      return Promise.resolve({
        ...page(from, to, after ? true : from > 1),
        has_later: before ? true : to < state.size,
        anchor_post_id: around,
      });
    });
    return state;
  }

  const mounted: { unmount: () => void }[] = [];

  function start(anchorId: string, accountId = 'acc-1') {
    let result!: ReturnType<typeof useChannelHistory>;
    const Harness = defineComponent({
      setup() {
        result = useChannelHistory(accountId, 'c1', anchorId);
        return () => h('div');
      },
    });
    mounted.push(mount(Harness, { global: { plugins: [[VueQueryPlugin, { queryClient: qc }]] } }));
    return result;
  }

  /** The reader goes elsewhere in the app. An unused query is dropped on a
   *  timer, so this waits one out. */
  async function leave(): Promise<void> {
    for (const wrapper of mounted.splice(0)) wrapper.unmount();
    await new Promise((resolve) => setTimeout(resolve));
  }

  function ids(history: ReturnType<typeof useChannelHistory>): string[] {
    return history.messages.value.map((m) => m.post_id);
  }

  function span(from: number, to: number): string[] {
    return Array.from({ length: to - from + 1 }, (_, i) => `p${from + i}`);
  }

  /** What was asked for, without the account. */
  function asked(): string[] {
    return urls().map((u) => u.replace('/api/mm/channels/c1/posts?account_id=acc-1', '') || 'newest');
  }

  function never(): Promise<ChannelPostsResponse> {
    return new Promise<ChannelPostsResponse>(() => {});
  }

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
    get.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    mounted.length = 0;
  });

  it('asks for the messages around it, and for nothing else', async () => {
    channel(200);
    const history = start('p100');
    expect(history.isLoading.value).toBe(true);
    expect(history.hasLater.value).toBe(false);
    await flushPromises();

    expect(get.mock.calls).toEqual([
      ['/api/mm/channels/c1/posts?account_id=acc-1&around_id=p100', { skipAuthRedirect: true }],
    ]);
    expect(ids(history)).toEqual(span(70, 130));
    expect(history.anchorPostId.value).toBe('p100');
    expect(history.hasEarlier.value).toBe(true);
    expect(history.hasLater.value).toBe(true);
    expect(history.channel.value?.display_name).toBe('Algemeen');
    expect(history.collapsedThreads.value).toBe(true);
    expect(history.currentUser.value?.user_id).toBe('me');
    expect(history.isLoading.value).toBe(false);
    expect(history.error.value).toBeNull();
    expect(history.isStale.value).toBe(false);
  });

  // Under collapsed threads a reply is not in the channel: the answer is a
  // window around its thread's own message, and names that one.
  it('shows the message the answer names, which for a reply is its thread', async () => {
    const endpoint = channel(200);
    endpoint.intercept = (params) =>
      params.get('around_id') === 'r7'
        ? Promise.resolve({ ...page(60, 120, true), has_later: true, anchor_post_id: 'p90' })
        : undefined;
    const history = start('r7');
    await flushPromises();

    expect(asked()).toEqual(['&around_id=r7']);
    expect(history.anchorPostId.value).toBe('p90');
    expect(ids(history)).not.toContain('r7');
  });

  describe('while the channel goes on after it', () => {
    it('does not poll', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      channel(200);
      start('p100');
      await flushPromises();
      await vi.advanceTimersByTimeAsync(95_000);
      expect(asked()).toEqual(['&around_id=p100']);
    });

    it('is not asked for again when the channel key is invalidated', async () => {
      channel(200);
      const history = start('p100');
      await flushPromises();

      await qc.invalidateQueries({ queryKey: unreadQk.channelPosts('acc-1', 'c1') });
      await qc.invalidateQueries({ queryKey: unreadQk.unread('acc-1') });
      await flushPromises();

      expect(asked()).toEqual(['&around_id=p100']);
      expect(ids(history)).toEqual(span(70, 130));
    });

    // A poll that was on its way when the reader left the channel page still
    // settles into the cache, under the window that took the page's place.
    it('leaves out a newest page that lands meanwhile', async () => {
      channel(200);
      const history = start('p100');
      await flushPromises();

      qc.setQueryData(channelQk.history('acc-1', 'c1'), {
        ...page(171, 200, true),
        collapsed_threads: false,
      });
      await flushPromises();

      expect(asked()).toEqual(['&around_id=p100']);
      expect(ids(history)).toEqual(span(70, 130));
      expect(history.hasLater.value).toBe(true);
      expect(history.collapsedThreads.value).toBe(true);
    });

    it('keeps the pages it grew by when the window is asked for again', async () => {
      const endpoint = channel(200);
      endpoint.intercept = (params) =>
        params.get('around_id') === 'r7'
          ? Promise.resolve({ ...page(70, 130, true), has_later: true, anchor_post_id: 'p100' })
          : undefined;
      const history = start('r7');
      await flushPromises();
      await history.loadLater();
      await history.loadEarlier();
      expect(ids(history)).toEqual(span(40, 160));

      // The thread moved on meanwhile, and the answer with it.
      endpoint.intercept = (params) =>
        params.has('around_id')
          ? Promise.resolve({
              ...page(170, 200, true),
              has_later: false,
              anchor_post_id: 'p185',
              collapsed_threads: false,
            })
          : undefined;
      await qc.refetchQueries({ queryKey: channelQk.window('acc-1', 'c1', 'r7') });
      await flushPromises();

      expect(asked()).toEqual(['&around_id=r7', '&after_id=p130', '&before_id=p70', '&around_id=r7']);
      expect(ids(history)).toEqual(span(40, 160));
      expect(history.hasLater.value).toBe(true);
      expect(history.anchorPostId.value).toBe('p100');
      expect(history.collapsedThreads.value).toBe(true);
    });

    it('pages forward from the newest message held', async () => {
      channel(200);
      const history = start('p100');
      await flushPromises();

      const loading = history.loadLater();
      expect(history.isLoadingLater.value).toBe(true);
      await loading;
      await flushPromises();

      expect(asked()).toEqual(['&around_id=p100', '&after_id=p130']);
      expect(ids(history)).toEqual(span(70, 160));
      expect(history.hasLater.value).toBe(true);
      // An "after" page says there is more earlier whatever the truth is.
      expect(history.hasEarlier.value).toBe(true);
      expect(history.isLoadingLater.value).toBe(false);
      expect(history.laterFailed.value).toBe(false);
    });

    it('keeps the start of a window that begins where the channel does', async () => {
      channel(200);
      const history = start('p10');
      await flushPromises();
      expect(history.hasEarlier.value).toBe(false);

      await history.loadLater();
      expect(ids(history)).toEqual(span(1, 70));
      expect(history.hasEarlier.value).toBe(false);
    });

    it('refuses a second later page while the first is on its way', async () => {
      channel(200);
      const history = start('p100');
      await flushPromises();
      await Promise.all([history.loadLater(), history.loadLater()]);
      expect(asked().filter((u) => u.includes('after_id'))).toHaveLength(1);
    });

    it('says so when a later page will not load, and tries again on request', async () => {
      const endpoint = channel(200);
      const history = start('p100');
      await flushPromises();
      endpoint.intercept = (params) =>
        params.get('after_id') ? Promise.reject(new ApiError(502, null, 'down')) : undefined;
      await history.loadLater();

      expect(history.laterFailed.value).toBe(true);
      expect(history.isLoadingLater.value).toBe(false);
      expect(ids(history)).toEqual(span(70, 130));
      expect(history.hasLater.value).toBe(true);
      expect(history.error.value).toBeNull();

      endpoint.intercept = () => undefined;
      await history.loadLater();
      expect(history.laterFailed.value).toBe(false);
      expect(ids(history)).toEqual(span(70, 160));
    });

    it('still pages back', async () => {
      channel(200);
      const history = start('p100');
      await flushPromises();
      await history.loadEarlier();

      expect(asked()).toEqual(['&around_id=p100', '&before_id=p70']);
      expect(ids(history)).toEqual(span(40, 130));
      expect(history.hasEarlier.value).toBe(true);
      // A "before" page says there is more later whatever the truth is. Here
      // it happens to be true, and the window stays one.
      expect(history.hasLater.value).toBe(true);
    });

    it('pages both ways at once without losing either page', async () => {
      channel(200);
      const history = start('p100');
      await flushPromises();
      await Promise.all([history.loadEarlier(), history.loadLater()]);
      expect(ids(history)).toEqual(span(40, 160));
    });
  });

  describe('once nothing later is left', () => {
    it('becomes the live page after paging forward: the newest page is laid over the window', async () => {
      const endpoint = channel(150);
      const history = start('p100');
      await flushPromises();
      expect(history.hasLater.value).toBe(true);

      // Someone writes between the last later page and the newest one.
      endpoint.intercept = (params) => {
        if (!params.has('after_id')) endpoint.size = 152;
        return undefined;
      };
      await history.loadLater();
      await flushPromises();

      expect(asked()).toEqual(['&around_id=p100', '&after_id=p130', 'newest']);
      expect(history.hasLater.value).toBe(false);
      expect(ids(history)).toEqual(span(70, 152));
      expect(new Set(ids(history)).size).toBe(ids(history).length);
      expect(history.hasEarlier.value).toBe(true);
      expect(history.anchorPostId.value).toBe('p100');
    });

    it('is the live page at once for a recent message', async () => {
      channel(110);
      const history = start('p100');
      await flushPromises();

      expect(asked()).toEqual(['&around_id=p100', 'newest']);
      expect(history.hasLater.value).toBe(false);
      expect(ids(history)).toEqual(span(70, 110));
      expect(history.hasEarlier.value).toBe(true);
    });

    it('starts the poll', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      const endpoint = channel(110);
      const history = start('p100');
      await flushPromises();
      expect(asked()).toEqual(['&around_id=p100', 'newest']);

      endpoint.size = 111;
      await vi.advanceTimersByTimeAsync(30_000);
      await flushPromises();

      expect(asked()).toEqual(['&around_id=p100', 'newest', 'newest']);
      expect(ids(history)).toEqual(span(70, 111));
    });

    it('follows the channel key from then on', async () => {
      const endpoint = channel(110);
      const history = start('p100');
      await flushPromises();

      endpoint.size = 112;
      await qc.invalidateQueries({ queryKey: unreadQk.channelPosts('acc-1', 'c1') });
      await flushPromises();

      expect(asked()).toEqual(['&around_id=p100', 'newest', 'newest']);
      expect(ids(history)).toEqual(span(70, 112));
    });

    it('asks for nothing later', async () => {
      channel(110);
      const history = start('p100');
      await flushPromises();
      await history.loadLater();
      expect(asked().some((u) => u.includes('after_id'))).toBe(false);
    });

    it('closes a gap with one wider look, as the live page does', async () => {
      const endpoint = channel(110);
      const history = start('p100');
      await flushPromises();

      endpoint.size = 180;
      await qc.invalidateQueries({ queryKey: channelQk.history('acc-1', 'c1') });
      await flushPromises();

      expect(asked().at(-1)).toBe('&limit=200');
      expect(ids(history)).toEqual(span(1, 180));
    });

    // The reader switched collapsed threads off in Mattermost: the messages
    // now come as the newest page shapes them, and are drawn that way.
    it('takes what the newest page says about the reader from then on', async () => {
      const endpoint = channel(110);
      const history = start('p100');
      await flushPromises();
      expect(history.collapsedThreads.value).toBe(true);

      endpoint.intercept = (params) =>
        params.has('around_id')
          ? undefined
          : Promise.resolve({
              ...page(82, 111, true),
              has_later: false,
              anchor_post_id: null,
              collapsed_threads: false,
              current_user: { ...page(1, 1, false).current_user!, user_id: 'nu' },
            });
      await qc.invalidateQueries({ queryKey: channelQk.history('acc-1', 'c1') });
      await flushPromises();

      expect(ids(history)).toEqual(span(70, 111));
      expect(history.collapsedThreads.value).toBe(false);
      expect(history.currentUser.value?.user_id).toBe('nu');
      expect(history.anchorPostId.value).toBe('p100');
    });

    it('keeps the window when the newest page will not load, and says it is from before', async () => {
      const endpoint = channel(110);
      endpoint.intercept = (params) =>
        params.has('around_id') ? undefined : Promise.reject(new ApiError(401, null, 'verlopen'));
      const history = start('p100');
      await flushPromises();

      expect(ids(history)).toEqual(span(70, 110));
      expect(history.error.value).toBeNull();
      expect(history.isLoading.value).toBe(false);
      expect(history.isStale.value).toBe(true);
      expect(history.hasLater.value).toBe(false);
      expect(history.collapsedThreads.value).toBe(true);
      expect(history.currentUser.value?.user_id).toBe('me');
    });

    it('takes an empty last page as the end too', async () => {
      const endpoint = channel(200);
      const history = start('p100');
      await flushPromises();
      // The messages after the window were deleted in the meantime.
      endpoint.size = 130;
      await history.loadLater();
      await flushPromises();

      expect(history.hasLater.value).toBe(false);
      expect(ids(history)).toEqual(span(70, 130));
      expect(asked().at(-1)).toBe('newest');
    });
  });

  // The channel was open before the search: its newest page is still in the
  // cache, older than the window. Laid over the window it would take away
  // every message newer than itself - the one asked for among them.
  describe('with the newest page of an earlier visit still cached', () => {
    const before = Date.now() - 120_000;

    it('does not lay it over a window into history', async () => {
      channel(200);
      qc.setQueryData(channelQk.history('acc-1', 'c1'), page(171, 200, true), { updatedAt: before });
      const history = start('p100');
      expect(ids(history)).toEqual([]);
      await flushPromises();

      expect(asked()).toEqual(['&around_id=p100']);
      expect(ids(history)).toEqual(span(70, 130));
      expect(history.hasLater.value).toBe(true);
    });

    // The window's messages are shaped by the setting its own answer names.
    it('takes what the window says about the reader, not what that page said', async () => {
      channel(200);
      const then = page(171, 200, true);
      qc.setQueryData(
        channelQk.history('acc-1', 'c1'),
        { ...then, collapsed_threads: false, current_user: { ...then.current_user!, user_id: 'toen' } },
        { updatedAt: before },
      );
      const history = start('p100');
      await flushPromises();

      expect(history.collapsedThreads.value).toBe(true);
      expect(history.currentUser.value?.user_id).toBe('me');
      expect(history.isStale.value).toBe(false);
    });

    it('does not lay it over a window that reaches the end, only the page asked for after it', async () => {
      const endpoint = channel(110);
      qc.setQueryData(channelQk.history('acc-1', 'c1'), page(61, 90, true), { updatedAt: before });
      let release!: (value: ChannelPostsResponse) => void;
      endpoint.intercept = (params) =>
        params.has('around_id')
          ? undefined
          : new Promise<ChannelPostsResponse>((resolve) => {
              release = resolve;
            });
      const history = start('p100');
      await flushPromises();

      expect(asked()).toEqual(['&around_id=p100', 'newest']);
      expect(ids(history)).toEqual(span(70, 110));

      release({ ...page(82, 111, true), has_later: false, anchor_post_id: null });
      await flushPromises();
      expect(ids(history)).toEqual(span(70, 111));
    });

    it('does not lay it over the window asked for on a second visit', async () => {
      const endpoint = channel(110);
      const first = start('p100');
      await flushPromises();
      expect(ids(first)).toEqual(span(70, 110));
      await leave();

      qc.setQueryData(channelQk.history('acc-1', 'c1'), page(61, 90, true), { updatedAt: before });
      endpoint.intercept = (params) => (params.has('around_id') ? undefined : never());
      get.mockClear();
      const again = start('p100');
      await flushPromises();

      expect(ids(again)).toEqual(span(70, 110));
      expect(asked()).toEqual(['&around_id=p100', 'newest']);
    });

    // The newest page is then the younger of the two, and a refresh that finds
    // nothing new never reports itself: a window kept from the first visit
    // would go on without the message.
    it('shows on a second visit what arrived during the first', async () => {
      const endpoint = channel(110);
      const first = start('p100');
      await flushPromises();

      endpoint.size = 111;
      await qc.invalidateQueries({ queryKey: unreadQk.channelPosts('acc-1', 'c1') });
      await flushPromises();
      expect(ids(first).at(-1)).toBe('p111');
      await leave();

      const again = start('p100');
      await flushPromises();
      expect(ids(again)).toEqual(span(70, 111));
    });
  });

  describe('when it does not load', () => {
    it('reports why, asks a refusal once and never for the newest page', async () => {
      const endpoint = channel(200);
      endpoint.intercept = () =>
        Promise.reject(new ApiError(404, { detail: 'message not found' }, 'message not found'));
      const history = start('p100');
      await flushPromises();

      expect(asked()).toEqual(['&around_id=p100']);
      expect(history.error.value).toBeInstanceOf(ApiError);
      expect((history.error.value as ApiError).body).toEqual({ detail: 'message not found' });
      expect(history.isLoading.value).toBe(false);
      expect(history.isStale.value).toBe(false);
      expect(history.hasLater.value).toBe(false);
      expect(history.anchorPostId.value).toBeNull();
      expect(ids(history)).toEqual([]);
    });

    it('tries a failing server again before giving up', async () => {
      const endpoint = channel(200);
      endpoint.intercept = () => Promise.reject(new ApiError(502, null, 'down'));
      const history = start('p100');
      await vi.waitFor(() => expect(history.error.value).not.toBeNull());
      expect(asked()).toEqual(['&around_id=p100', '&around_id=p100', '&around_id=p100']);
    });

    it('asks for the window again on request, and keeps the reason up meanwhile', async () => {
      const endpoint = channel(200);
      endpoint.intercept = () => Promise.reject(new ApiError(429, null, 'te veel'));
      const history = start('p100');
      await flushPromises();
      expect((history.error.value as ApiError).status).toBe(429);

      let release!: (value: ChannelPostsResponse) => void;
      endpoint.intercept = () =>
        new Promise<ChannelPostsResponse>((resolve) => {
          release = resolve;
        });
      const again = history.refetch();
      await flushPromises();
      expect(history.isFetching.value).toBe(true);
      expect(history.isLoading.value).toBe(false);
      expect((history.error.value as ApiError).status).toBe(429);

      release({ ...page(70, 130, true), has_later: true, anchor_post_id: 'p100' });
      await again;
      await flushPromises();
      expect(history.error.value).toBeNull();
      expect(ids(history)).toEqual(span(70, 130));
      expect(history.hasLater.value).toBe(true);
    });
  });

  it('keeps the windows of two servers apart', async () => {
    channel(200);
    const one = start('p100', 'acc-1');
    const two = start('p100', 'acc-2');
    await flushPromises();

    expect(urls()).toEqual([
      '/api/mm/channels/c1/posts?account_id=acc-1&around_id=p100',
      '/api/mm/channels/c1/posts?account_id=acc-2&around_id=p100',
    ]);
    await one.loadLater();
    expect(ids(one)).toEqual(span(70, 160));
    expect(ids(two)).toEqual(span(70, 130));
  });

  it('takes the name from the newest page when the window came without one', async () => {
    const endpoint = channel(110);
    endpoint.intercept = (params) =>
      params.has('around_id')
        ? Promise.resolve({
            ...page(70, 110, true),
            channel: { ...page(1, 1, false).channel, display_name: '', team_display_name: null },
            has_later: false,
            anchor_post_id: 'p100',
          })
        : undefined;
    const history = start('p100');
    expect(history.channel.value).toBeNull();
    await flushPromises();
    expect(history.channel.value?.display_name).toBe('Algemeen');
  });

  it.each(['loadLater', 'loadEarlier'] as const)(
    'takes the name from the page %s brings when the window came without one',
    async (load) => {
      const endpoint = channel(200);
      endpoint.intercept = (params) =>
        params.has('around_id')
          ? Promise.resolve({
              ...page(70, 130, true),
              channel: { ...page(1, 1, false).channel, display_name: '', team_display_name: null },
              has_later: true,
              anchor_post_id: 'p100',
            })
          : undefined;
      const history = start('p100');
      await flushPromises();
      expect(history.channel.value?.display_name).toBe('');

      await history[load]();
      expect(history.channel.value?.display_name).toBe('Algemeen');
      expect(history.hasLater.value).toBe(true);
    },
  );
});

describe('useChannelHistory without a message to open at', () => {
  it('holds no window: nothing later, nothing to show, and no later page to ask for', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
    get.mockReset();
    get.mockResolvedValue(page(31, 60, true));
    let history!: ReturnType<typeof useChannelHistory>;
    const Harness = defineComponent({
      setup() {
        history = useChannelHistory('acc-1', 'c1');
        return () => h('div');
      },
    });
    mount(Harness, { global: { plugins: [[VueQueryPlugin, { queryClient: qc }]] } });
    await flushPromises();

    expect(history.hasLater.value).toBe(false);
    expect(history.anchorPostId.value).toBeNull();
    await history.loadLater();
    expect(get).toHaveBeenCalledTimes(1);
    expect(history.isLoadingLater.value).toBe(false);
    expect(qc.getQueryCache().getAll().map((q) => q.queryKey)).toEqual([
      channelQk.history('acc-1', 'c1'),
    ]);
  });
});

describe('anchorFromQuery', () => {
  const ID = 'abcdefghijklmnopqrstuvwx12';

  it('takes a Mattermost id', () => {
    expect(ID).toHaveLength(26);
    expect(anchorFromQuery(ID)).toBe(ID);
    expect(anchorFromQuery('0'.repeat(26))).toBe('0'.repeat(26));
  });

  it.each([
    ['nothing', undefined],
    ['a bare key', null],
    ['an empty value', ''],
    ['spaces', ' '.repeat(26)],
    ['one character short', ID.slice(1)],
    ['one character long', `${ID}a`],
    ['an id with a space before it', ` ${ID.slice(1)}`],
    ['an id with a newline after it', `${ID}\n`],
    ['capitals', ID.toUpperCase()],
    ['accented letters', 'één'.padEnd(26, 'e')],
    ['an emoji', `${'a'.repeat(24)}🙂`],
    ['quotes', `"${ID.slice(2)}"`],
    ['a selector', `${ID.slice(4)}"],*`],
    ['a path', `../${ID.slice(3)}`],
    ['a very long value', 'a'.repeat(5000)],
    ['the parameter given twice', [ID, ID]],
    ['a number', 26],
    ['an object', { id: ID }],
  ])('ignores %s', (_label, value) => {
    expect(anchorFromQuery(value)).toBeUndefined();
  });
});

describe('pollAfter', () => {
  it.each([404, 422])('stops for a channel that is not there (%i)', (status) => {
    expect(pollAfter(new ApiError(status, null, 'weg'))).toBe(false);
  });

  it.each([
    ['nothing went wrong', null],
    ['a dead Mattermost token', new ApiError(401, null, 'verlopen')],
    ['a server that is down', new ApiError(502, null, 'down')],
    ['a dropped connection', new TypeError('Failed to fetch')],
  ])('keeps looking when %s', (_label, error) => {
    expect(pollAfter(error)).toBe(30_000);
  });
});
