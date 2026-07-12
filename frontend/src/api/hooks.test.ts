import { defineComponent, h } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, api } from './client';
import type { Card, CardList, Settings } from '../types/api';
import { qk, useCancelCleanup, useMarkHintSeen, usePatchCard, useUpdateNotes } from './hooks';

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'c1',
    source: 'mattermost',
    source_id: 'post-1',
    track: 'inbox',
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
  // reset the Tiptap selection and made the cursor jump mid-typing while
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
