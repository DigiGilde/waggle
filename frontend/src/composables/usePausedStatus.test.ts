import { effectScope, nextTick, ref, type EffectScope, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePausedStatus } from './usePausedStatus';

describe('usePausedStatus', () => {
  let scope: EffectScope;
  let query: Ref<string>;
  let text: Ref<string>;
  let spoken: Readonly<Ref<string>>;

  function start(initial = '') {
    query = ref('');
    text = ref(initial);
    scope = effectScope();
    spoken = scope.run(() => usePausedStatus(text, query))!;
  }
  const pass = async (ms: number) => {
    await nextTick();
    vi.advanceTimersByTime(ms);
  };

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    scope.stop();
    vi.useRealTimers();
  });

  it('starts with the text there is', () => {
    start('2 treffers');
    expect(spoken.value).toBe('2 treffers');
  });

  it('takes a new text over after 600 ms, and not before', async () => {
    start();
    text.value = '1 treffer';
    await pass(599);
    expect(spoken.value).toBe('');
    await pass(1);
    expect(spoken.value).toBe('1 treffer');
  });

  it('waits on while the typing goes on and the text stays', async () => {
    start();
    query.value = 'no';
    text.value = '1 treffer';
    await pass(400);
    query.value = 'not';
    await pass(400);
    expect(spoken.value).toBe('');
    await pass(200);
    expect(spoken.value).toBe('1 treffer');
  });

  it('clears at once, and drops a text that was still waiting', async () => {
    start('2 treffers');
    text.value = '1 treffer';
    await pass(100);
    text.value = '';
    await nextTick();
    expect(spoken.value).toBe('');
    await pass(5000);
    expect(spoken.value).toBe('');
  });

  it('leaves no timer behind', async () => {
    start();
    text.value = '1 treffer';
    await nextTick();
    expect(vi.getTimerCount()).toBe(1);
    scope.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
