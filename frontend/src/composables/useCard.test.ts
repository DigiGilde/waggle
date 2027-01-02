import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { VueQueryPlugin, QueryClient } from '@tanstack/vue-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';

vi.mock('../api/client', async (original) => ({
  ...await original<typeof import('../api/client')>(),
  api: { get: vi.fn() },
}));
const todo = ref<{ items: Card[] }>();
const reading = ref<{ items: Card[] }>();
vi.mock('../api/hooks', () => ({
  qk: { card: (id: string) => ['card', id] },
  useCards: () => ({ data: todo }),
  useReadingList: () => ({ data: reading }),
}));

import { api, ApiError } from '../api/client';
import { ONBOARDING_CARD_ID } from '../lib/onboardingCard';
import type { Card } from '../types/api';
import { useCard } from './useCard';

const apiGet = vi.mocked(api.get);

const C1 = '00000000-0000-4000-8000-000000000001';
const C2 = '00000000-0000-4000-8000-000000000002';
const C3 = '00000000-0000-4000-8000-000000000003';

const makeCard = (id: string, notes = ''): Card => ({ id, notes }) as Card;

function open(id: string) {
  let result!: ReturnType<typeof useCard>;
  mount(defineComponent({
    setup() {
      result = useCard(id);
      return () => h('div');
    },
  }), {
    global: {
      plugins: [[VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } }) }]],
    },
  });
  return result;
}

// One that is still mounted would react to what the next test does to the lists.
enableAutoUnmount(afterEach);

describe('useCard', () => {
  beforeEach(() => {
    apiGet.mockReset();
    todo.value = { items: [] };
    reading.value = { items: [] };
  });

  it.each([['todo', todo], ['reading list', reading]])('takes a card from the %s without a request', async (_name, list) => {
    list.value = { items: [makeCard(C1)] };
    const { card, state } = open(C1);
    await flushPromises();
    expect(card.value?.id).toBe(C1);
    expect(state.value).toBe('ready');
    expect(apiGet).not.toHaveBeenCalled();
  });

  it('fetches one that neither list holds', async () => {
    apiGet.mockResolvedValue(makeCard(C1));
    const { card, state } = open(C1);
    expect(state.value).toBe('loading');
    await flushPromises();
    expect(apiGet).toHaveBeenCalledWith(`/api/cards/${C1}`);
    expect(card.value?.id).toBe(C1);
  });

  it('prefers the copy of the list once that is there', async () => {
    apiGet.mockResolvedValue(makeCard(C2));
    const { card } = open(C2);
    await flushPromises();
    todo.value = { items: [makeCard(C2, 'verse kopie')] };
    await flushPromises();
    expect(card.value?.notes).toBe('verse kopie');
    expect(apiGet).toHaveBeenCalledOnce();
  });

  it('keeps the card while it moves from one list to the other', async () => {
    apiGet.mockReturnValue(new Promise(() => {}));
    todo.value = { items: [makeCard(C1)] };
    const { card, state } = open(C1);
    todo.value = { items: [] };
    await flushPromises();
    expect(card.value?.id).toBe(C1);
    expect(state.value).toBe('ready');
    reading.value = { items: [makeCard(C1, 'aangekomen')] };
    await flushPromises();
    expect(card.value?.notes).toBe('aangekomen');
  });

  it('tells a card that is not there from one that did not load', async () => {
    apiGet.mockRejectedValue(new ApiError(404, null, 'HTTP 404'));
    const gone = open(C1);
    await flushPromises();
    expect(gone.state.value).toBe('not-found');

    apiGet.mockRejectedValue(new ApiError(503, null, 'HTTP 503'));
    const failed = open(C3);
    await vi.waitFor(() => expect(failed.state.value).toBe('failed'));
    apiGet.mockResolvedValue(makeCard(C3));
    failed.retry();
    await vi.waitFor(() => expect(failed.state.value).toBe('ready'));
  });

  it.each(['../export', '..', 'c1', `${C1}/../../export`, ''])('asks the server for nothing when the address holds "%s"', async (id) => {
    const { state } = open(id);
    await flushPromises();
    expect(state.value).toBe('not-found');
    expect(apiGet).not.toHaveBeenCalled();
  });

  it('has the card of the tour, which the server does not know', async () => {
    const { card } = open(ONBOARDING_CARD_ID);
    await flushPromises();
    expect(card.value?.id).toBe(ONBOARDING_CARD_ID);
    expect(apiGet).not.toHaveBeenCalled();
  });
});
