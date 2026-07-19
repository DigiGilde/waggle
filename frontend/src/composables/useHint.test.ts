import { computed, ref } from 'vue';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/hooks', () => ({
  useSettings: vi.fn(),
  useMarkHintSeen: vi.fn(),
}));

import * as hooks from '../api/hooks';
import { useHint } from './useHint';

function mockSettings(opts: { isSuccess: boolean; hints_seen: string[] }) {
  (hooks.useSettings as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
    isSuccess: ref(opts.isSuccess),
    data: computed(() => ({
      sync_interval_seconds: 300,
      theme: 'system',
      open_links_in_desktop_app: false,
      hints_seen: opts.hints_seen,
    })),
  });
}

describe('useHint', () => {
  const mutate = vi.fn();
  beforeEach(() => {
    mutate.mockClear();
    (hooks.useMarkHintSeen as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ mutate });
  });

  it('is inactive while settings are loading', () => {
    mockSettings({ isSuccess: false, hints_seen: [] });
    expect(useHint('hint.token.v1').active.value).toBe(false);
  });

  it('is active when loaded and key not seen', () => {
    mockSettings({ isSuccess: true, hints_seen: [] });
    expect(useHint('hint.token.v1').active.value).toBe(true);
  });

  it('is inactive when key already seen', () => {
    mockSettings({ isSuccess: true, hints_seen: ['hint.token.v1'] });
    expect(useHint('hint.token.v1').active.value).toBe(false);
  });

  it('dismiss() calls the mutation with the key', () => {
    mockSettings({ isSuccess: true, hints_seen: [] });
    useHint('hint.token.v1').dismiss();
    expect(mutate).toHaveBeenCalledWith('hint.token.v1');
  });
});
