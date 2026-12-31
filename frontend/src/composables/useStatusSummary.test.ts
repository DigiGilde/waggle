import { ref } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const current = ref();
const planned = ref();
let refreshMs: number | undefined;
vi.mock('../api/statuses', () => ({
  useCurrentStatuses: (_enabled: unknown, ms?: number) => {
    refreshMs = ms;
    return { data: current };
  },
  usePlannedStatuses: () => ({ data: planned }),
}));

import { useStatusSummary } from './useStatusSummary';

const summary = useStatusSummary(ref(true));
const show = (emoji: string, text: string) => {
  current.value = { items: [{ status: null }, { status: { emoji, text, expires_at: null } }] };
};

describe('useStatusSummary', () => {
  beforeEach(() => {
    current.value = undefined;
    planned.value = undefined;
  });

  it('asks the servers less often than the status page does', () => {
    expect(refreshMs).toBe(300_000);
  });

  it('says nothing without a status', () => {
    expect(summary.value).toBeUndefined();
  });

  it('shows the emoji and the text', () => {
    show('palm_tree', 'Vakantie');
    expect(summary.value).toBe('🌴 Vakantie');
  });

  it('leaves out an emoji that is an image', () => {
    show('waggle_bij', 'Bijen');
    expect(summary.value).toBe('Bijen');
    show('waggle_bij', '');
    expect(summary.value).toBe('Ingesteld');
  });

  it('puts one that was not set first', () => {
    show('palm_tree', 'Vakantie');
    planned.value = { items: [{ state: 'failed' }, { state: 'scheduled' }] };
    expect(summary.value).toBe('1 niet gezet');
  });
});
