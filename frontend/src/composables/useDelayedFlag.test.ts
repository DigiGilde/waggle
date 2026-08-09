import { effectScope, nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useDelayedFlag } from './useDelayedFlag';

describe('useDelayedFlag', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('stays false for a flag that clears before the delay', async () => {
    const busy = ref(false);
    const shown = useDelayedFlag(busy, 600);

    busy.value = true;
    await nextTick();
    vi.advanceTimersByTime(300);
    busy.value = false;
    await nextTick();
    vi.advanceTimersByTime(600);

    expect(shown.value).toBe(false);
  });

  it('turns true once the flag outlasts the delay', async () => {
    const busy = ref(false);
    const shown = useDelayedFlag(busy, 600);

    busy.value = true;
    await nextTick();
    expect(shown.value).toBe(false);

    vi.advanceTimersByTime(600);
    expect(shown.value).toBe(true);
  });

  it('clears again as soon as the flag drops', async () => {
    const busy = ref(true);
    const shown = useDelayedFlag(busy, 600);
    await nextTick();
    vi.advanceTimersByTime(600);
    expect(shown.value).toBe(true);

    busy.value = false;
    await nextTick();
    expect(shown.value).toBe(false);
  });

  it('does not fire after the scope is disposed', async () => {
    const busy = ref(false);
    const scope = effectScope();
    let shown!: ReturnType<typeof useDelayedFlag>;
    scope.run(() => {
      shown = useDelayedFlag(busy, 600);
    });

    busy.value = true;
    await nextTick();
    scope.stop();
    vi.advanceTimersByTime(600);

    expect(shown.value).toBe(false);
  });
});
