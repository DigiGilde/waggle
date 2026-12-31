import { defineComponent, h, ref } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import { QueryClient, VueQueryPlugin, useQuery } from '@tanstack/vue-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, api } from './client';
import type { Card, CardList, ChannelContextResponse, Settings } from '../types/api';
import {
  qk,
  useAddReaction,
  useCancelCleanup,
  useChannelContext,
  useDeleteMe,
  useMarkHintSeen,
  usePatchCard,
  usePostThreads,
  useRemoveReaction,
  useThread,
  useUpdateNotes,
} from './hooks';

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'c1',
    source: 'mattermost',
    source_id: 'post-1',
    track: 'todo',
    position: 100,
    started_at: null,
    completed_at: null,
    bubble_up_at: null,
    is_bubbled: false,
    viewed_at: null,
    cleanup_status: 'not_applicable',
    cleanup_attempts: 0,
    cleanup_last_error: null,
    cleanup_last_attempt_at: null,
    cleanup_scheduled_at: null,
    source_data: {},
    notes: '',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeList(cards: Card[]): CardList {
  return { items: cards, total: cards.length, has_more: false };
}

/**
 * Mount a harness component that calls the given setup function and provides
 * a fresh QueryClient via VueQueryPlugin. Returns the result from setup for
 * use in test assertions.
 */
function withQueryClient<T extends object>(
  setupFn: () => T,
  qc: QueryClient,
): T {
  let result!: T;
  const Harness = defineComponent({
    setup() {
      result = setupFn();
      return () => h('div');
    },
  });
  mount(Harness, {
    global: {
      plugins: [[VueQueryPlugin, { queryClient: qc }]],
    },
  });
  return result;
}

describe('usePatchCard - optimistic updates', () => {
  let qc: QueryClient;
  const fetchMock = vi.fn();

  beforeEach(() => {
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('applies completed_at change to qk.cards immediately, before server responds', () => {
    const now = '2026-05-01T12:00:00Z';
    const card = makeCard({ id: 'c1', completed_at: null });
    qc.setQueryData(qk.cards, makeList([card]));

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(card), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    const result = withQueryClient(() => usePatchCard(), qc);
    result.mutate({ id: 'c1', completed_at: now });

    // Cache must be updated SYNCHRONOUSLY (no flushPromises needed). Awaiting
    // cancelQueries before setQueryData would push the cache update into
    // a microtask after Vue has flushed the DnD state change, causing
    // the drop-flicker reported in #41. The assertion runs before the
    // mutationFn microtask completes; no useQuery subscriber means the
    // post-invalidate refetch never fires, so the optimistic value stays.
    expect(qc.getQueryData<CardList>(qk.cards)?.items[0].completed_at).toBe(now);
  });

  it('rolls back to previous state when the server returns an error', async () => {
    const card = makeCard({ id: 'c1', completed_at: null });
    qc.setQueryData(qk.cards, makeList([card]));

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'boom' }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    }));

    const result = withQueryClient(() => usePatchCard(), qc);
    result.mutate({ id: 'c1', completed_at: '2026-05-01T12:00:00Z' });

    await flushPromises();
    expect(result.isError.value).toBe(true);

    const list = qc.getQueryData<CardList>(qk.cards);
    expect(list?.items[0].completed_at).toBeNull();
  });

  it('applies position optimistically so drop animations do not snap back', () => {
    const card = makeCard({ id: 'c1', position: 100 });
    qc.setQueryData(qk.cards, makeList([card]));

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(card), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    const result = withQueryClient(() => usePatchCard(), qc);
    result.mutate({ id: 'c1', position: 999 });

    // Position must be reflected synchronously - same reason as the
    // completed_at test above. The post-onSettled invalidate reconciles to
    // the server truth (which may differ if renumber kicked in).
    expect(qc.getQueryData<CardList>(qk.cards)?.items[0].position).toBe(999);
  });

  it('applies patch to reading-list cache when card lives there', () => {
    const now = '2026-02-01T00:00:00Z';
    const card = makeCard({ id: 'c2', track: 'reading_list', completed_at: null });
    qc.setQueryData(qk.readingList, makeList([card]));

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(card), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    const result = withQueryClient(() => usePatchCard(), qc);
    result.mutate({ id: 'c2', completed_at: now });

    expect(
      qc.getQueryData<CardList>(qk.readingList)?.items[0].completed_at,
    ).toBe(now);
  });

  it('leaves list unchanged when card is not in it (findIndex < 0)', () => {
    const other = makeCard({ id: 'other' });
    qc.setQueryData(qk.cards, makeList([other]));

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(other), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    const result = withQueryClient(() => usePatchCard(), qc);
    result.mutate({ id: 'c1', completed_at: '2026-05-01T12:00:00Z' });

    const list = qc.getQueryData<CardList>(qk.cards);
    expect(list?.items).toHaveLength(1);
    expect(list?.items[0].id).toBe('other');
  });

  it('refetches only once the last of overlapping patches settles', async () => {
    const card = makeCard({ id: 'c1' });
    qc.setQueryData(qk.cards, makeList([card]));
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

    let resolveSecond!: (r: Response) => void;
    const ok = () => new Response(JSON.stringify(card), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    fetchMock
      .mockResolvedValueOnce(ok())
      .mockReturnValueOnce(new Promise<Response>((r) => { resolveSecond = r; }));

    const result = withQueryClient(() => usePatchCard(), qc);
    result.mutate({ id: 'c1', position: 200 });
    result.mutate({ id: 'c1', position: 300 });
    await flushPromises();

    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(qc.getQueryData<CardList>(qk.cards)?.items[0].position).toBe(300);

    resolveSecond(ok());
    await flushPromises();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.cards });
  });
});

describe('useCancelCleanup', () => {
  let qc: QueryClient;
  const fetchMock = vi.fn();

  beforeEach(() => {
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the restored card on 200', async () => {
    const card = makeCard({ id: 'c1', started_at: '2026-05-01T12:00:00Z', completed_at: null });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(card), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    const result = withQueryClient(() => useCancelCleanup(), qc);

    let res: Card | undefined;
    try {
      res = await result.mutateAsync('c1');
    } catch {
      // handled below
    }
    expect(res?.id).toBe('c1');
    expect(res?.completed_at).toBeNull();
  });

  it('throws ApiError(410) when the window has expired', async () => {
    fetchMock.mockResolvedValueOnce(new Response(
      JSON.stringify({ detail: 'cleanup window expired' }),
      { status: 410, headers: { 'content-type': 'application/json' } },
    ));

    const result = withQueryClient(() => useCancelCleanup(), qc);

    let err: unknown;
    try {
      await result.mutateAsync('c1');
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(410);
  });
});

describe('useUpdateNotes - targeted cache write', () => {
  let qc: QueryClient;
  const fetchMock = vi.fn();

  beforeEach(() => {
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Regression test: invalidateQueries(qk.cards) used to trigger a refetch
  // that fed the new value back through MarkdownEditor -> setContent, which
  // reset the editor selection and made the cursor jump mid-typing while
  // autosave fired. The hook must NOT invalidate the cards/reading-list
  // queries; instead it should patch the matching card directly.
  it('updates only the matching card in qk.cards without invalidating the query', async () => {
    const a = makeCard({ id: 'c1', notes: '' });
    const b = makeCard({ id: 'c2', notes: 'unchanged' });
    qc.setQueryData(qk.cards, makeList([a, b]));

    const updated = makeCard({ id: 'c1', notes: 'hello', updated_at: '2026-04-26T12:00:00Z' });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(updated), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

    const result = withQueryClient(() => useUpdateNotes(), qc);
    await result.mutateAsync({ id: 'c1', notes: 'hello' });

    const list = qc.getQueryData<CardList>(qk.cards);
    expect(list?.items).toHaveLength(2);
    expect(list?.items[0].notes).toBe('hello');
    expect(list?.items[0].updated_at).toBe('2026-04-26T12:00:00Z');
    expect(list?.items[1].notes).toBe('unchanged');

    // No invalidate on cards or reading-list. Either of those would trigger
    // a refetch and reintroduce the cursor-jump regression.
    const invalidatedKeys = invalidateSpy.mock.calls.map((c) => c[0]?.queryKey);
    expect(invalidatedKeys).not.toContainEqual(qk.cards);
    expect(invalidatedKeys).not.toContainEqual(qk.readingList);
  });

  it('also patches the reading-list cache when the card lives there', async () => {
    const card = makeCard({ id: 'c1', track: 'reading_list', notes: '' });
    qc.setQueryData(qk.readingList, makeList([card]));

    const updated = makeCard({ id: 'c1', track: 'reading_list', notes: 'note' });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(updated), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    const result = withQueryClient(() => useUpdateNotes(), qc);
    await result.mutateAsync({ id: 'c1', notes: 'note' });

    expect(qc.getQueryData<CardList>(qk.readingList)?.items[0].notes).toBe('note');
  });

  it('leaves a list unchanged when the card is not in it', async () => {
    const other = makeCard({ id: 'other', notes: 'keep' });
    qc.setQueryData(qk.cards, makeList([other]));

    const updated = makeCard({ id: 'c1', notes: 'hello' });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(updated), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    const result = withQueryClient(() => useUpdateNotes(), qc);
    await result.mutateAsync({ id: 'c1', notes: 'hello' });

    const list = qc.getQueryData<CardList>(qk.cards);
    expect(list?.items).toHaveLength(1);
    expect(list?.items[0].id).toBe('other');
    expect(list?.items[0].notes).toBe('keep');
  });

  const answer = (card: Card) =>
    new Response(JSON.stringify(card), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  it('patches the /notities list too', async () => {
    const noted = [...qk.cards, 'noted'];
    qc.setQueryData(noted, makeList([makeCard({ notes: 'oud' })]));
    fetchMock.mockResolvedValueOnce(answer(makeCard({ notes: 'nieuw' })));

    const result = withQueryClient(() => useUpdateNotes(), qc);
    await result.mutateAsync({ id: 'c1', notes: 'nieuw' });

    expect(qc.getQueryData<CardList>(noted)?.items[0].notes).toBe('nieuw');
  });

  it('sends the next save only after the previous one is answered', async () => {
    let answerFirst!: (r: Response) => void;
    fetchMock
      .mockReturnValueOnce(new Promise<Response>((resolve) => { answerFirst = resolve; }))
      .mockResolvedValueOnce(answer(makeCard({ notes: 'een twee' })));

    const result = withQueryClient(() => useUpdateNotes(), qc);
    const first = result.mutateAsync({ id: 'c1', notes: 'een' });
    const second = result.mutateAsync({ id: 'c1', notes: 'een twee' });
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    answerFirst(answer(makeCard({ notes: 'een' })));
    await Promise.all([first, second]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not let a list request from before the save bring the old text back', async () => {
    let answerStale!: (list: CardList) => void;
    const queryFn = vi
      .fn<() => Promise<CardList>>()
      .mockReturnValueOnce(new Promise((resolve) => { answerStale = resolve; }))
      .mockResolvedValue(makeList([makeCard({ notes: 'nieuw' })]));
    qc.setQueryData(qk.cards, makeList([makeCard({ notes: 'oud' })]));
    fetchMock.mockResolvedValueOnce(answer(makeCard({ notes: 'nieuw' })));

    const result = withQueryClient(() => {
      useQuery({ queryKey: qk.cards, queryFn });
      return useUpdateNotes();
    }, qc);
    await flushPromises();
    expect(queryFn).toHaveBeenCalledTimes(1);

    await result.mutateAsync({ id: 'c1', notes: 'nieuw' });
    answerStale(makeList([makeCard({ notes: 'oud' })]));
    await flushPromises();

    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(qc.getQueryData<CardList>(qk.cards)?.items[0].notes).toBe('nieuw');
  });
});

describe('useMarkHintSeen - optimistic update', () => {
  let qc: QueryClient;

  beforeEach(() => {
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('optimistically adds the key to cached settings', async () => {
    qc.setQueryData(qk.settings, {
      sync_interval_seconds: 300,
      theme: 'system',
      open_links_in_desktop_app: false,
      hints_seen: [],
    });
    vi.spyOn(api, 'post').mockResolvedValue({
      sync_interval_seconds: 300,
      theme: 'system',
      open_links_in_desktop_app: false,
      hints_seen: ['hint.token.v1'],
    });
    const mut = withQueryClient(() => useMarkHintSeen(), qc);
    mut.mutate('hint.token.v1');
    // Optimistic update is synchronous in onMutate.
    expect(qc.getQueryData<Settings>(qk.settings)?.hints_seen).toContain('hint.token.v1');
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith('/api/settings/hints-seen', { key: 'hint.token.v1' });
  });
});

function makeContextPage(
  ids: string[],
  overrides: Partial<ChannelContextResponse> = {},
): ChannelContextResponse {
  return {
    messages: ids.map((id) => ({
      post_id: id,
      author_id: 'u1',
      author_username: 'sam',
      author_display_name: 'Sam',
      message: id,
      posted_at: '2026-08-07T12:00:00Z',
      is_root: false,
      is_saved: id === 'm5',
      reactions: [],
    })),
    saved_post_id: 'm5',
    has_more_before: null,
    has_more_after: null,
    oldest_post_id: ids[0] ?? null,
    newest_post_id: ids[ids.length - 1] ?? null,
    ...overrides,
  };
}

describe('useChannelContext - a full refetch truncates the page chain', () => {
  let qc: QueryClient;
  const fetchMock = vi.fn();

  beforeEach(() => {
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // This is why useChannelContext sets staleTime: Infinity and
  // refetchOnWindowFocus: false, and why the reaction mutations must not
  // invalidate qk.context. TanStack refetches an infinite query by replaying
  // the chain forward from pages[0]; after "load older", pages[0] is a
  // before-page whose has_more_after is null (the backend reports only the
  // direction it queried), so the replay stops and every later page - including
  // the one holding the saved post - is dropped.
  it('drops every page after a before-page, saved post included', async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(new Response(
        JSON.stringify(
          url.includes('before_id=m3')
            ? makeContextPage(['m1', 'm2'], { has_more_before: false })
            : makeContextPage(['m3', 'm5', 'm7'], {
                has_more_before: true,
                has_more_after: false,
              }),
        ),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )),
    );

    const q = withQueryClient(() => useChannelContext('card-1', ref(true)), qc);
    await flushPromises();

    const pageIds = () =>
      q.data.value?.pages.map((p) => p.messages.map((m) => m.post_id));

    expect(pageIds()).toEqual([['m3', 'm5', 'm7']]);

    await q.fetchPreviousPage();
    await flushPromises();
    expect(pageIds()).toEqual([['m1', 'm2'], ['m3', 'm5', 'm7']]);

    await q.refetch();
    await flushPromises();
    expect(pageIds()).toEqual([['m1', 'm2']]);
    expect(pageIds()?.flat()).not.toContain('m5');

    // The before-page really was requested via the before_id cursor.
    expect(fetchMock.mock.calls.map((c) => c[0])).toContain(
      '/api/mm/context/card-1?before_id=m3',
    );
  });
});

describe('reaction mutations - invalidation scope', () => {
  let qc: QueryClient;
  const fetchMock = vi.fn();

  beforeEach(() => {
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Guard for the truncation above: invalidating qk.context would refetch the
  // context query and collapse it to a single before-page. isStaleByTime()
  // returns true on isInvalidated before it ever consults staleTime, so
  // staleTime: Infinity does not cover this on its own.
  it.each([
    ['useAddReaction', useAddReaction],
    ['useRemoveReaction', useRemoveReaction],
  ])('%s invalidates the thread key but not the context key', async (_name, hook) => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

    const result = withQueryClient(() => hook(), qc);
    await result.mutateAsync({ cardId: 'c1', postId: 'p1', emoji: 'tada' });
    await flushPromises();

    const invalidatedKeys = invalidateSpy.mock.calls.map((c) => c[0]?.queryKey);
    expect(invalidatedKeys).toContainEqual(qk.thread('c1'));
    expect(invalidatedKeys).not.toContainEqual(qk.context('c1'));
    expect(invalidatedKeys).toContainEqual(qk.postThreads('c1'));
  });
});

describe('usePostThreads', () => {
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

  function threadBody(rootId: string) {
    return {
      root_post_id: rootId,
      saved_post_id: '',
      messages: [],
      current_user: {
        user_id: 'u-me',
        display_name: 'Ik',
        username: 'me',
        avatar_version: 0,
        mine: true,
      },
    };
  }

  it('asks the context thread route once per opened root', async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        new Response(JSON.stringify(threadBody(url.split('/').pop() ?? '')), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );

    const opened = withQueryClient(() => usePostThreads(() => 'card-1', () => ['p-1', 'p-2']), qc);
    await flushPromises();

    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).toContain('/api/mm/context/card-1/thread/p-1');
    expect(urls).toContain('/api/mm/context/card-1/thread/p-2');
    expect([...opened.value.threads.keys()].sort()).toEqual(['p-1', 'p-2']);
  });

  it('separates a failed thread from the ones that arrived', async () => {
    fetchMock.mockImplementation((url: string) =>
      url.endsWith('p-2')
        ? Promise.resolve(new Response('nope', { status: 502 }))
        : Promise.resolve(
            new Response(JSON.stringify(threadBody('p-1')), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          ),
    );

    const opened = withQueryClient(() => usePostThreads(() => 'card-1', () => ['p-1', 'p-2']), qc);
    await flushPromises();

    expect(opened.value.threads.has('p-1')).toBe(true);
    expect([...opened.value.failed]).toEqual(['p-2']);
  });

  it('fetches nothing when no root is open', async () => {
    const opened = withQueryClient(() => usePostThreads(() => 'card-1', () => []), qc);
    await flushPromises();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(opened.value.threads.size).toBe(0);
  });
});

describe('useThread - reactive cardId', () => {
  // CardDetailsModal keeps the same instance while stepping through a section
  // with j/k, so useThread must refetch when its cardId getter starts returning
  // a different id rather than staying pinned to the first one.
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

  it('refetches the thread when the cardId getter starts returning a new id', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ messages: [], current_user: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const cardId = ref('card-A');
    const { data } = withQueryClient(() => useThread(() => cardId.value, () => true), qc);
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/mm/thread/card-A'),
      expect.anything(),
    );
    void data;

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ messages: [], current_user: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    cardId.value = 'card-B';
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/mm/thread/card-B'),
      expect.anything(),
    );
  });
});

describe('useDeleteMe', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem('waggle:draft:reply:card:c1', 'geheime tekst');
    window.localStorage.setItem('waggle-theme', 'dark');
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    window.localStorage.clear();
  });

  function answer(status: number, body: unknown): QueryClient {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const qc = new QueryClient();
    qc.setQueryData(qk.cards, makeList([makeCard()]));
    return qc;
  }

  it('leaves no local copies behind', async () => {
    const qc = answer(200, { account_deleted: true, logout_url: null });
    const remove = withQueryClient(() => useDeleteMe(), qc);

    await remove.mutateAsync({ confirmation: 'sam@example.com' });

    expect(window.localStorage.getItem('waggle:draft:reply:card:c1')).toBeNull();
    expect(window.localStorage.getItem('waggle-theme')).toBe('dark');
    expect(qc.getQueryData(qk.cards)).toBeUndefined();
  });

  it('keeps them when the account was not deleted', async () => {
    const qc = answer(400, { detail: 'Bevestiging klopt niet' });
    const remove = withQueryClient(() => useDeleteMe(), qc);

    await expect(remove.mutateAsync({ confirmation: 'x' })).rejects.toBeInstanceOf(ApiError);

    expect(window.localStorage.getItem('waggle:draft:reply:card:c1')).toBe('geheime tekst');
    expect(qc.getQueryData(qk.cards)).toBeDefined();
  });
});
