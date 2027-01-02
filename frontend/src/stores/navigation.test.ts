import { beforeEach, describe, expect, it } from 'vitest';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';

import { followNavigation, isNavigating } from './navigation';

const page = { template: '<div />' };
let router: Router;
/** The check of the session, which every navigation waits for. */
let checks: (() => void)[];

beforeEach(async () => {
  checks = [];
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: page },
      { path: '/a', component: page },
      { path: '/b', component: page },
      { path: '/weg', component: () => Promise.reject(new Error('offline')) },
    ],
  });
  followNavigation(router);
  router.beforeEach(() => new Promise<void>((resolve) => checks.push(resolve)));
  const start = router.push('/');
  await expect.poll(() => checks.length).toBe(1);
  checks[0]();
  await start;
});

describe('isNavigating', () => {
  it('holds until the other page is there', async () => {
    expect(isNavigating.value).toBe(false);
    const going = router.push('/a');
    await expect.poll(() => checks.length).toBe(2);
    expect(isNavigating.value).toBe(true);
    checks[1]();
    await going;
    expect(isNavigating.value).toBe(false);
  });

  it('goes on for the one that overtook another', async () => {
    const first = router.push('/a');
    await expect.poll(() => checks.length).toBe(2);
    const second = router.push('/b');
    await expect.poll(() => checks.length).toBe(3);
    checks[1]();
    await first;
    expect(isNavigating.value).toBe(true);
    checks[2]();
    await second;
    expect(isNavigating.value).toBe(false);
  });

  it('ends when the other page cannot be loaded', async () => {
    const going = router.push('/weg').catch(() => 'failed');
    await expect.poll(() => checks.length).toBe(2);
    checks[1]();
    expect(await going).toBe('failed');
    expect(isNavigating.value).toBe(false);
  });
});
