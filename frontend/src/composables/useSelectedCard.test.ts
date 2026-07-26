import { ref } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/client', () => ({
  api: { get: vi.fn() },
}));

import { api } from '../api/client';
import type { Card } from '../types/api';
import { useSelectedCard } from './useSelectedCard';

const apiGet = api.get as unknown as ReturnType<typeof vi.fn>;

function makeCard(id: string): Card {
  return {
    id,
    account_id: null,
    source: 'mattermost',
    source_id: `post-${id}`,
    track: 'inbox',
    position: 100,
    started_at: null,
    completed_at: '2026-01-01T00:00:00Z',
    bubble_up_at: null,
    is_bubbled: false,
    viewed_at: null,
    cleanup_status: 'not_applicable',
    cleanup_attempts: 0,
    cleanup_last_error: null,
    cleanup_last_attempt_at: null,
    cleanup_scheduled_at: null,
    source_data: {},
    notes: 'bewaren',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

describe('useSelectedCard', () => {
  beforeEach(() => {
    apiGet.mockReset();
  });

  it('resolves a card from the loaded list without a request', async () => {
    const list = ref([makeCard('c1')]);
    const { open, selected } = useSelectedCard(() => list.value);

    open('c1');
    await flushPromises();

    expect(selected.value?.id).toBe('c1');
    expect(apiGet).not.toHaveBeenCalled();
  });

  it('fetches a card the list does not hold so the modal still opens', async () => {
    // GET /api/cards returns only the 50 most recent completed cards; the
    // overview pages link to noted cards of any age.
    apiGet.mockResolvedValue(makeCard('c-old'));
    const { open, selected } = useSelectedCard(() => []);

    open('c-old');
    await flushPromises();

    expect(apiGet).toHaveBeenCalledWith('/api/cards/c-old');
    expect(selected.value?.id).toBe('c-old');
  });

  it('stays closed when the card cannot be fetched', async () => {
    apiGet.mockRejectedValue(new Error('HTTP 404'));
    const { open, selected } = useSelectedCard(() => []);

    open('gone');
    await flushPromises();

    expect(selected.value).toBeNull();
  });

  it('prefers the list copy once the list arrives', async () => {
    const list = ref<Card[]>([]);
    apiGet.mockResolvedValue(makeCard('c2'));
    const { open, selected } = useSelectedCard(() => list.value);

    open('c2');
    await flushPromises();
    expect(apiGet).toHaveBeenCalledTimes(1);

    const fromList = { ...makeCard('c2'), notes: 'verse kopie' };
    list.value = [fromList];
    await flushPromises();

    expect(selected.value?.notes).toBe('verse kopie');
    expect(apiGet).toHaveBeenCalledTimes(1);
  });
});
