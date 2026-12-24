import { ref } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const current = ref();
const planned = ref();
vi.mock('../api/statuses', () => ({
  useCurrentStatuses: () => ({ data: current }),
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

  it('says nothing without a status', () => {
    expect(summary.value).toBeUndefined();
  });

  it('shows the emoji and the text, cut to fit', () => {
    show('palm_tree', 'Vakantie');
    expect(summary.value).toBe('🌴 Vakantie');
    show('palm_tree', 'Vrij tot en met maandag 4 januari');
    expect(summary.value).toBe('🌴 Vrij tot en met maan…');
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
