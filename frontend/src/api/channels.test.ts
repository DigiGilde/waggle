import { defineComponent, h } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChannelPostsResponse, ThreadMessage } from '../types/api';
import { ApiError, api } from './client';
import { channelQk, pollAfter, useChannelHistory } from './channels';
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
