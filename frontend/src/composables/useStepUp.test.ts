import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, type EffectScope } from 'vue';

const { push, back, entry, listeners } = vi.hoisted(() => ({
  push: vi.fn(),
  back: vi.fn(),
  listeners: { afterEach: new Set<() => void>(), onError: new Set<() => void>() },
  entry: { back: null as string | null },
}));
function listen(to: Set<() => void>, fn: () => void) {
  to.add(fn);
  return () => to.delete(fn);
}
vi.mock('vue-router', () => ({
  useRouter: () => ({
    push,
    back,
    resolve: () => ({ href: '/menu' }),
    afterEach: (fn: () => void) => listen(listeners.afterEach, fn),
    onError: (fn: () => void) => listen(listeners.onError, fn),
    options: { history: { state: entry } },
  }),
}));

import { useStepUp as useStepUpInScope } from './useStepUp';

let scope: EffectScope;
const useStepUp = () => scope.run(useStepUpInScope)!;

const MENU = { name: 'menu' };

describe('useStepUp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    entry.back = null;
    scope = effectScope();
  });
  afterEach(() => scope.stop());

  it('is a step back when the page above is where the reader came from', () => {
    entry.back = '/menu';
    useStepUp()(MENU);
    expect(back).toHaveBeenCalledOnce();
    expect(push).not.toHaveBeenCalled();
  });

  it.each([null, '/', '/kanalen/a1/c2'])('opens the page above when the page before was %s', (previous) => {
    entry.back = previous;
    useStepUp()(MENU);
    expect(push).toHaveBeenCalledExactlyOnceWith(MENU);
    expect(back).not.toHaveBeenCalled();
  });

  // The page stays up while the session is checked, and by then the entry is that of the page above.
  it('takes one step for two presses', () => {
    entry.back = '/menu';
    const stepUp = useStepUp();
    stepUp(MENU);
    entry.back = '/';
    stepUp(MENU);
    expect(back).toHaveBeenCalledOnce();
    expect(push).not.toHaveBeenCalled();
  });

  // Offline, the page above cannot be loaded.
  it.each(['afterEach', 'onError'] as const)('can be pressed again once the router is done (%s)', (event) => {
    const stepUp = useStepUp();
    stepUp(MENU);
    for (const settle of listeners[event]) settle();
    stepUp(MENU);
    expect(push).toHaveBeenCalledTimes(2);
  });

  it('stops listening with the page', () => {
    useStepUp();
    scope.stop();
    expect(listeners.afterEach.size + listeners.onError.size).toBe(0);
  });
});
