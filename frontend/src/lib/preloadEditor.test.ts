import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';

import { preloadEditor } from './preloadEditor';

const Stub = { template: '<div />' };

function setUp(isFetching: () => number) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inloggen', component: Stub },
      { path: '/', component: Stub, meta: { requiresAuth: true } },
      { path: '/leeslijst', component: Stub, meta: { requiresAuth: true } },
    ],
  });
  const load = vi.fn();
  preloadEditor(router, { isFetching }, load);
  return { router, load };
}

describe('preloadEditor', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('leaves the login page alone, and loads once on the pages behind it', async () => {
    const { router, load } = setUp(() => 0);
    await router.push('/inloggen');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(load).not.toHaveBeenCalled();

    await router.push('/');
    await router.push('/leeslijst');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('lets the data of the page go first', async () => {
    let fetching = 1;
    const { router, load } = setUp(() => fetching);
    await router.push('/');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(load).not.toHaveBeenCalled();

    fetching = 0;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not wait forever for a request that hangs', async () => {
    const { router, load } = setUp(() => 1);
    await router.push('/');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
