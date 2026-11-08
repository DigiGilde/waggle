import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';

import { _resetNowForTests, useNow } from './useNow';

describe('useNow', () => {
  beforeEach(() => {
    _resetNowForTests();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-08T10:00:00Z'));
  });
  afterEach(() => {
    _resetNowForTests();
    vi.useRealTimers();
  });

  it('advances every 15 seconds', () => {
    const scope = effectScope();
    const now = scope.run(() => useNow())!;
    const start = now.value;
    vi.advanceTimersByTime(15_000);
    expect(now.value).toBe(start + 15_000);
    scope.stop();
  });

  it('shares one interval and clears it after the last scope stops', () => {
    const a = effectScope();
    const b = effectScope();
    a.run(() => useNow());
    b.run(() => useNow());
    expect(vi.getTimerCount()).toBe(1);
    a.stop();
    expect(vi.getTimerCount()).toBe(1);
    b.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('restarts when a new subscriber arrives', () => {
    const a = effectScope();
    a.run(() => useNow());
    a.stop();
    const b = effectScope();
    const now = b.run(() => useNow())!;
    const start = now.value;
    vi.advanceTimersByTime(15_000);
    expect(now.value).toBe(start + 15_000);
    b.stop();
  });
});
