import { computed, defineComponent, h, ref } from 'vue';
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CardContent, CardContentResponse } from '../types/api';
import { ONBOARDING_CARD_ID } from '../lib/onboardingCard';
import { _resetCardContentCache, useCardsContent } from './cardContent';
import { api } from './client';

function content(overrides: Partial<CardContent> = {}): CardContent {
  return {
    post_id: 'p1',
    message: 'hallo',
    author_id: 'u1',
    author_username: 'sam',
    author_display_name: 'Sam Example',
    author_avatar_version: 0,
    channel_display_name: 'Algemeen',
    channel_type: 'O',
    team_name: 'team',
    posted_at: '2026-04-27T00:00:00Z',
    reply_count: 0,
    attachments: [],
    ...overrides,
  };
}

// Mounted harnesses stay live until the test ends: a leftover one keeps
// observing its query and would fire a request the next test counts.
const mounted: VueWrapper[] = [];

function withQueryClient<T extends object>(setupFn: () => T, qc: QueryClient): T {
  let result!: T;
  const Harness = defineComponent({
    setup() {
      result = setupFn();
      return () => h('div');
    },
  });
  mounted.push(mount(Harness, { global: { plugins: [[VueQueryPlugin, { queryClient: qc }]] } }));
  return result;
}

describe('useCardsContent', () => {
  let qc: QueryClient;
  const post = vi.spyOn(api, 'post');

  beforeEach(() => {
    _resetCardContentCache();
    post.mockReset();
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    while (mounted.length) mounted.pop()?.unmount();
    qc.clear();
  });

  it('fetches one POST for the sorted ids and looks content up by card id', async () => {
    post.mockResolvedValue({ items: { b: content({ message: 'van b' }) }, missing: [] });
    const lookup = withQueryClient(() => useCardsContent(ref(['b', 'a'])), qc);
    await flushPromises();

    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/api/mm/cards/content', { card_ids: ['a', 'b'] });
    expect(lookup.value.content('b')?.message).toBe('van b');
    expect(lookup.value.content('a')).toBeUndefined();
    expect(lookup.value.isError).toBe(false);
  });

  it('reports a card the backend could not resolve as missing', async () => {
    post.mockResolvedValue({ items: {}, missing: ['gone'] });
    const lookup = withQueryClient(() => useCardsContent(ref(['gone'])), qc);
    await flushPromises();

    expect(lookup.value.isMissing('gone')).toBe(true);
    expect(lookup.value.content('gone')).toBeUndefined();
  });

  it('chunks more than 200 ids into several POSTs and merges the results', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `card-${String(i).padStart(3, '0')}`);
    post.mockImplementation(async (_path: string, body?: unknown) => {
      const sent = (body as { card_ids: string[] }).card_ids;
      const items: Record<string, CardContent> = {};
      for (const id of sent) items[id] = content({ message: `bericht ${id}` });
      return { items, missing: [] } as CardContentResponse;
    });

    const lookup = withQueryClient(() => useCardsContent(ref(ids)), qc);
    await flushPromises();

    expect(post).toHaveBeenCalledTimes(2);
    const sizes = post.mock.calls.map((c) => (c[1] as { card_ids: string[] }).card_ids.length);
    expect(sizes).toEqual([200, 50]);
    expect(lookup.value.content('card-000')?.message).toBe('bericht card-000');
    expect(lookup.value.content('card-249')?.message).toBe('bericht card-249');
  });

  it('does not fetch when there are no ids', async () => {
    const lookup = withQueryClient(() => useCardsContent(ref([])), qc);
    await flushPromises();

    expect(post).not.toHaveBeenCalled();
    expect(lookup.value.isLoading).toBe(false);
  });

  it('serves a card the list already fetched without asking for it again', async () => {
    post.mockResolvedValue({ items: { a: content({ message: 'uit de lijst' }) }, missing: [] });
    withQueryClient(() => useCardsContent(ref(['a', 'b'])), qc);
    await flushPromises();
    post.mockClear();

    // What the card-details modal does: one card, opened from that list.
    const single = withQueryClient(() => useCardsContent(ref(['a'])), qc);
    await flushPromises();

    expect(single.value.content('a')?.message).toBe('uit de lijst');
    expect(post).not.toHaveBeenCalled();
  });

  it('does fetch a single card the list never covered', async () => {
    post.mockResolvedValue({ items: { a: content() }, missing: [] });
    withQueryClient(() => useCardsContent(ref(['a'])), qc);
    await flushPromises();
    post.mockClear();

    post.mockResolvedValue({ items: { z: content({ message: 'apart' }) }, missing: [] });
    const single = withQueryClient(() => useCardsContent(ref(['z'])), qc);
    await flushPromises();

    expect(post).toHaveBeenCalledWith('/api/mm/cards/content', { card_ids: ['z'] });
    expect(single.value.content('z')?.message).toBe('apart');
  });

  it('keeps the onboarding demo card out of the request and answers it locally', async () => {
    post.mockResolvedValue({ items: {}, missing: [] });
    const lookup = withQueryClient(
      () => useCardsContent(ref([ONBOARDING_CARD_ID, 'real'])),
      qc,
    );
    await flushPromises();

    expect(post).toHaveBeenCalledWith('/api/mm/cards/content', { card_ids: ['real'] });
    expect(lookup.value.content(ONBOARDING_CARD_ID)?.message).toContain('rondleiding');
    expect(lookup.value.isMissing(ONBOARDING_CARD_ID)).toBe(false);
  });

  it('never sends a request that is only the demo card', async () => {
    const lookup = withQueryClient(() => useCardsContent(ref([ONBOARDING_CARD_ID])), qc);
    await flushPromises();

    expect(post).not.toHaveBeenCalled();
    expect(lookup.value.content(ONBOARDING_CARD_ID)).toBeDefined();
  });

  it('surfaces a failed fetch and refetches on demand', async () => {
    post.mockRejectedValueOnce(new Error('mattermost error: TimeoutError'));
    const lookup = withQueryClient(() => useCardsContent(ref(['a'])), qc);
    await flushPromises();

    expect(lookup.value.isError).toBe(true);
    expect(lookup.value.content('a')).toBeUndefined();

    post.mockResolvedValue({ items: { a: content({ message: 'na retry' }) }, missing: [] });
    lookup.value.refetch();
    await flushPromises();

    expect(lookup.value.isError).toBe(false);
    expect(lookup.value.content('a')?.message).toBe('na retry');
  });

  it('refetches when the id set changes', async () => {
    const ids = ref(['a']);
    post.mockResolvedValue({ items: { a: content() }, missing: [] });
    const lookup = withQueryClient(() => useCardsContent(computed(() => ids.value)), qc);
    await flushPromises();
    expect(post).toHaveBeenCalledTimes(1);

    post.mockResolvedValue({ items: { a: content(), b: content({ message: 'nieuw' }) }, missing: [] });
    ids.value = ['a', 'b'];
    await flushPromises();

    expect(post).toHaveBeenCalledTimes(2);
    expect(lookup.value.content('b')?.message).toBe('nieuw');
  });
});
