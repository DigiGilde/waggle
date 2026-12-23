import { defineComponent, h, ref } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountStatusResponse, AccountsResponse, UnreadRow } from '../types/api';
import { onAuthExpired } from './client';
import { usePromotePost } from './promote';
import {
  isRateLimited,
  isTokenExpired,
  rowKey,
  unreadQk,
  useAddPostvakReaction,
  useMarkThreadRead,
  useRemovePostvakReaction,
  useSetAutoFollowThreads,
  useSetThreadFollowing,
  useUnread,
  useUnreadChannelPosts,
  useUnreadThreadPosts,
} from './unread';

function withQueryClient<T extends object>(setupFn: () => T, qc: QueryClient): T {
  let result!: T;
  const Harness = defineComponent({
    setup() {
      result = setupFn();
      return () => h('div');
    },
  });
  mount(Harness, { global: { plugins: [[VueQueryPlugin, { queryClient: qc }]] } });
  return result;
}

function makeAccount(overrides: Partial<AccountStatusResponse> = {}): AccountStatusResponse {
  return {
    id: 'acc-1',
    provider: 'mattermost',
    connected: true,
    label: 'Rijksoverheid',
    base_url: 'https://mm.example',
    username: 'sam',
    status: 'ok',
    status_detail: null,
    last_verified_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeRow(overrides: Partial<UnreadRow> = {}): UnreadRow {
  return {
    channel_id: 'c1',
    channel_type: 'O',
    display_name: 'algemeen',
    team_id: 't1',
    unread_count: 2,
    mention_count: 0,
    muted: false,
    threads: [],
    participant_ids: [],
    priority: 'feed',
    priority_source: 'default',
    last_activity_at: 1000,
    ...overrides,
  };
}

describe('useUnread', () => {
  let qc: QueryClient;
  const fetchMock = vi.fn();

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function accountsResponse(accounts: AccountStatusResponse[]): AccountsResponse {
    return { accounts };
  }

  function jsonResponse(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  it('reports no account when nothing is connected', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(accountsResponse([])));
    const state = withQueryClient(() => useUnread(), qc);
    await flushPromises();

    expect(state.value.hasNoAccount).toBe(true);
    expect(state.value.isLoading).toBe(false);
    expect(state.value.rows).toEqual([]);
  });

  // Both accounts hand out the same channel id, which is what a Mattermost id
  // does across two servers: the merge has to keep them apart, and `rowKey` is
  // the only thing standing between them and one row overwriting the other.
  it('merges rows from every connected account, keeping a shared channel id apart', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.startsWith('/api/accounts')) {
        return Promise.resolve(
          jsonResponse(accountsResponse([makeAccount({ id: 'a1' }), makeAccount({ id: 'a2', label: 'Ander team' })])),
        );
      }
      const label = url.includes('account_id=a1') ? 'algemeen' : 'forum';
      return Promise.resolve(jsonResponse({ items: [makeRow({ channel_id: 'shared', display_name: label })] }));
    });

    const state = withQueryClient(() => useUnread(), qc);
    await flushPromises();

    expect(state.value.hasNoAccount).toBe(false);
    expect(state.value.isAllFailed).toBe(false);
    expect(state.value.rows.map((r) => [r.accountId, r.display_name])).toEqual([
      ['a1', 'algemeen'],
      ['a2', 'forum'],
    ]);
    expect(state.value.rows.map(rowKey)).toEqual(['a1-shared', 'a2-shared']);
    expect(new Set(state.value.rows.map(rowKey)).size).toBe(2);
  });

  it('keeps rows from the accounts that succeeded when one account fails', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.startsWith('/api/accounts')) {
        return Promise.resolve(
          jsonResponse(accountsResponse([makeAccount({ id: 'a1' }), makeAccount({ id: 'a2' })])),
        );
      }
      if (url.includes('account_id=a1')) {
        return Promise.resolve(jsonResponse({ items: [makeRow()] }));
      }
      return Promise.resolve(new Response('nope', { status: 502 }));
    });

    const state = withQueryClient(() => useUnread(), qc);
    await flushPromises();

    expect(state.value.isAllFailed).toBe(false);
    expect(state.value.rows).toHaveLength(1);
    expect(state.value.accountErrors).toHaveLength(1);
    expect(state.value.accountErrors[0].accountId).toBe('a2');
  });

  // Vue Query keeps `data` across a failing refetch. Reading the error only
  // when there is no data would present arbitrarily old rows as live, with no
  // banner anywhere - the one case an empty and a broken Postvak look alike.
  it('records an account error even while its stale rows are still on screen', async () => {
    let failing = false;
    fetchMock.mockImplementation((url: string) => {
      if (url.startsWith('/api/accounts')) {
        return Promise.resolve(
          jsonResponse(accountsResponse([makeAccount({ id: 'a1' }), makeAccount({ id: 'a2' })])),
        );
      }
      if (url.includes('account_id=a1')) {
        return failing
          ? Promise.resolve(new Response('nope', { status: 502 }))
          : Promise.resolve(jsonResponse({ items: [makeRow()] }));
      }
      return Promise.resolve(jsonResponse({ items: [] }));
    });

    const state = withQueryClient(() => useUnread(), qc);
    await flushPromises();
    expect(state.value.rows).toHaveLength(1);

    failing = true;
    await qc.refetchQueries({ queryKey: ['unread', 'a1'] });
    await flushPromises();

    expect(state.value.rows).toHaveLength(1);
    expect(state.value.accountErrors.map((e) => e.accountId)).toEqual(['a1']);
  });

  it('hands back the same row for a channel a poll did not change', async () => {
    let quiet = 1;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/accounts')) return jsonResponse(accountsResponse([makeAccount()]));
      const items = [
        makeRow({ channel_id: 'same' }),
        makeRow({ channel_id: 'changes', unread_count: quiet++ }),
      ];
      return jsonResponse({ items });
    });
    const state = withQueryClient(() => useUnread(), qc);
    await flushPromises();
    const before = state.value.rows;
    await qc.refetchQueries({ queryKey: unreadQk.unread('acc-1') });
    await flushPromises();

    const after = state.value.rows;
    expect(after.map((r) => r.unread_count)).toEqual([2, 2]);
    expect(before[1]!.unread_count).toBe(1);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
  });

  it('flags isAllFailed distinctly from an empty (all-succeeded, zero rows) result', async () => {
    function stub(unread: () => Response) {
      fetchMock.mockImplementation((url: string) =>
        Promise.resolve(
          url.startsWith('/api/accounts')
            ? jsonResponse(accountsResponse([makeAccount({ id: 'a1' })]))
            : unread(),
        ),
      );
    }

    stub(() => new Response('nope', { status: 502 }));
    const broken = withQueryClient(() => useUnread(), qc);
    await flushPromises();

    expect(broken.value.isAllFailed).toBe(true);
    expect(broken.value.rows).toEqual([]);

    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    stub(() => jsonResponse({ items: [] }));
    const empty = withQueryClient(() => useUnread(), qc);
    await flushPromises();

    // Same empty `rows`, and the only thing telling the two apart.
    expect(empty.value.rows).toEqual([]);
    expect(empty.value.isAllFailed).toBe(false);
    expect(empty.value.accountErrors).toEqual([]);
    expect(empty.value.hasNoAccount).toBe(false);
  });
});

describe('error classifiers', () => {
  it('recognizes a 429 as rate limited and a 401 as token expired', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', { status: 429 })));

    const result = withQueryClient(
      () => useUnreadChannelPosts(() => 'a1', () => 'ch1'),
      qc,
    );
    await flushPromises();

    expect(result.isError.value).toBe(true);
    expect(isRateLimited(result.error.value)).toBe(true);
    expect(isTokenExpired(result.error.value)).toBe(false);
    vi.unstubAllGlobals();
  });
});

// These reach Mattermost with the linked token, so a 401 means that token is
// dead. Read as an ended Waggle session it signs the reader out and sweeps
// what they were writing.
describe('a dead Mattermost token on a call a message makes', () => {
  const REACTION = { accountId: 'a1', channelId: 'ch1', postId: 'p1', emoji: 'tada' };
  let stopListening: () => void;
  const signedOut = vi.fn();

  beforeEach(() => {
    signedOut.mockReset();
    stopListening = onAuthExpired(signedOut);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () =>
        new Response(JSON.stringify({ detail: 'Koppel de server opnieuw' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
  });

  afterEach(() => {
    stopListening();
    vi.unstubAllGlobals();
  });

  function client(): QueryClient {
    return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  }

  it.each([
    ['following a thread', () => useSetThreadFollowing(), { accountId: 'a1', channelId: 'ch1', threadId: 'r1', following: true }],
    ['adding a reaction', () => useAddPostvakReaction(), REACTION],
    ['removing a reaction', () => useRemovePostvakReaction(), REACTION],
    [
      'putting a message on a list',
      () => usePromotePost(),
      { accountId: 'a1', channelId: 'ch1', postId: 'p1', destination: { track: 'reading_list' } },
    ],
  ] as const)('fails %s in place', async (_what, hook, vars) => {
    const mutation = withQueryClient(hook as () => { mutateAsync: (v: unknown) => Promise<unknown> }, client());

    await expect(mutation.mutateAsync(vars)).rejects.toSatisfy(isTokenExpired);
    expect(signedOut).not.toHaveBeenCalled();
  });

  it('fails loading a thread in place', async () => {
    const result = withQueryClient(
      () => useUnreadThreadPosts(() => 'a1', () => 'ch1', () => ['r1']),
      client(),
    );
    await flushPromises();

    expect(result.value.failedCount).toBe(1);
    expect(signedOut).not.toHaveBeenCalled();
  });
});

describe('useSetAutoFollowThreads', () => {
  function seeded() {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    qc.setQueryData(unreadQk.unread('a1'), {
      items: [makeRow({ channel_id: 'c1' }), makeRow({ channel_id: 'c2' })],
    });
    const setting = (channelId: string) =>
      qc
        .getQueryData<{ items: UnreadRow[] }>(unreadQk.unread('a1'))
        ?.items.find((r) => r.channel_id === channelId)?.auto_follow_threads;
    return { qc, setting };
  }

  afterEach(() => vi.unstubAllGlobals());

  // The menu reads the row: reopened while the write is in flight, it has to
  // show the new setting already.
  it('shows the new setting on the row at once, and on that row only', async () => {
    const { qc, setting } = seeded();
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => (answer = r))));
    const invalidate = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue();

    const mutation = withQueryClient(() => useSetAutoFollowThreads(), qc);
    const done = mutation.mutateAsync({ accountId: 'a1', channelId: 'c1', enabled: true });
    await flushPromises();

    expect(setting('c1')).toBe(true);
    expect(setting('c2')).toBeFalsy();

    answer(
      new Response(JSON.stringify({ channel_id: 'c1', enabled: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await done;
    expect(invalidate).toHaveBeenCalledWith({ queryKey: unreadQk.unread('a1') });
  });

  it('puts the old setting back when the write fails, and still refetches', async () => {
    const { qc, setting } = seeded();
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => (answer = r))));
    const invalidate = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue();

    const mutation = withQueryClient(() => useSetAutoFollowThreads(), qc);
    const done = mutation.mutateAsync({ accountId: 'a1', channelId: 'c1', enabled: true });
    await flushPromises();
    expect(setting('c1')).toBe(true);

    answer(new Response('{}', { status: 502 }));
    await expect(done).rejects.toBeTruthy();

    expect(setting('c1')).toBeFalsy();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: unreadQk.unread('a1') });
  });
});

describe('useMarkThreadRead', () => {
  // The only level that sees the request body. The component test mocks the
  // hook away, so a dropped channel_id would surface as a 422 in production.
  it('sends the channel the thread lives in, alongside the timestamp', async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ previous_last_viewed_at: 1 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const mutation = withQueryClient(() => useMarkThreadRead(), qc);
    await mutation.mutateAsync({
      accountId: 'a1',
      threadId: 'r1',
      channelId: 'ch1',
      timestamp: 5,
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/mm/unread/threads/r1/read');
    expect(JSON.parse(init.body)).toEqual({ account_id: 'a1', channel_id: 'ch1', timestamp: 5 });
    vi.unstubAllGlobals();
  });
});

describe('useUnreadChannelPosts', () => {
  let qc: QueryClient;
  const fetchMock = vi.fn();

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('does not fetch before the account and channel are known', async () => {
    const result = withQueryClient(() => useUnreadChannelPosts(() => '', () => 'ch1'), qc);
    await flushPromises();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.data.value).toBeUndefined();
  });

  it('fetches the channel window keyed by account and channel', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          channel_id: 'ch1',
          unread_count: 1,
          unread_post_ids: ['p1'],
          has_earlier: false,
          messages: [],
          current_user: { user_id: 'u', display_name: 'Ik', username: 'me', avatar_version: 0, mine: true },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    withQueryClient(() => useUnreadChannelPosts(() => 'a1', () => 'ch1'), qc);
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/mm/unread/channels/ch1/posts?account_id=a1&limit_before=0&limit_after=30',
      expect.anything(),
    );
  });

  it('carries a widened window into the url and the query key', async () => {
    const body = {
      channel_id: 'ch1',
      unread_count: 1,
      unread_post_ids: ['p1'],
      has_earlier: false,
      messages: [],
      current_user: { user_id: 'u', display_name: 'Ik', username: 'me', avatar_version: 0, mine: true },
    };
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const window = ref({ before: 5, after: 30 });
    withQueryClient(
      () => useUnreadChannelPosts(() => 'a1', () => 'ch1', window),
      qc,
    );
    await flushPromises();

    window.value = { before: 25, after: 30 };
    await flushPromises();

    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/mm/unread/channels/ch1/posts?account_id=a1&limit_before=25&limit_after=30',
      expect.anything(),
    );
  });
});
