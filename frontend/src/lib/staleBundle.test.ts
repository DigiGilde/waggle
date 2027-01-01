import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';

import {
  deployedBuild,
  entryScriptOf,
  importQuietly,
  installStaleBundleRecovery,
  isChunkLoadError,
  OFFLINE_NOTIFICATION_ID,
  reloadOnce,
  type RecoveryDeps,
} from './staleBundle';

const Stub = { template: '<div />' };

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, v),
  };
}

function makeDeps(overrides: Partial<RecoveryDeps> = {}) {
  let clock = 1_000_000;
  const storage = memoryStorage();
  const deps = {
    storage: () => storage,
    now: () => clock,
    assign: vi.fn<(url: string) => void>(),
    runningEntry: () => '/assets/index-old.js',
    fetchIndex: vi.fn(async () => '<script type="module" crossorigin src="/assets/index-new.js"></script>'),
    isOnline: () => true,
    notifier: { add: vi.fn(), remove: vi.fn() },
    ...overrides,
  };
  return { deps, advance: (ms: number) => (clock += ms) };
}

describe('isChunkLoadError', () => {
  it.each([
    'Failed to fetch dynamically imported module: https://w/assets/Settings-abc.js',
    'error loading dynamically imported module: https://w/assets/Settings-abc.js',
    'Importing a module script failed.',
    'Unable to preload CSS for /assets/Settings-abc.css',
  ])('recognises %s', (message) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(true);
  });

  it('ignores other errors', () => {
    expect(isChunkLoadError(new Error('Network request failed'))).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });
});

describe('reloadOnce', () => {
  it('loads the target as a full page', () => {
    const { deps } = makeDeps();
    expect(reloadOnce('/instellingen', deps)).toBe(true);
    expect(deps.assign).toHaveBeenCalledWith('/instellingen');
  });

  it('does not reload again right after a reload, so a broken deploy cannot loop', () => {
    const { deps, advance } = makeDeps();
    reloadOnce('/instellingen', deps);
    advance(5_000);
    expect(reloadOnce('/instellingen', deps)).toBe(false);
    advance(10_000);
    expect(reloadOnce('/instellingen', deps)).toBe(true);
    expect(deps.assign).toHaveBeenCalledTimes(2);
  });

  it('does not reload when storage is unavailable', () => {
    const { deps } = makeDeps({
      storage: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    expect(reloadOnce('/instellingen', deps)).toBe(false);
    expect(deps.assign).not.toHaveBeenCalled();
  });
});

describe('entryScriptOf / deployedBuild', () => {
  const built = '<head><script type="module" crossorigin src="/assets/index-abc.js"></script></head>';

  it('reads the entry bundle from a built index.html', () => {
    expect(entryScriptOf(built)).toBe('/assets/index-abc.js');
    expect(entryScriptOf('<html></html>')).toBeNull();
  });

  it('reports a newer build only when the entry changed', async () => {
    expect(await deployedBuild('/assets/index-old.js', async () => built)).toBe('newer');
    expect(await deployedBuild('/assets/index-abc.js', async () => built)).toBe('current');
    expect(await deployedBuild(null, async () => built)).toBe('current');
  });

  it('treats a failed or unparseable fetch as unreachable', async () => {
    const offline = async () => {
      throw new TypeError('Load failed');
    };
    expect(await deployedBuild('/assets/index-old.js', offline)).toBe('unreachable');
    expect(await deployedBuild('/assets/index-old.js', async () => 'bad gateway')).toBe('unreachable');
  });

  it('does not fetch when the browser knows it is offline', async () => {
    const fetchIndex = vi.fn(async () => built);
    expect(await deployedBuild('/assets/index-old.js', fetchIndex, () => false)).toBe('unreachable');
    expect(fetchIndex).not.toHaveBeenCalled();
  });
});

describe('installStaleBundleRecovery', () => {
  let router: Router;

  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  function makeRouter(settings: () => Promise<unknown>) {
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: Stub },
        { path: '/instellingen', component: settings },
        { path: '/leeslijst', component: Stub },
      ],
    });
    return router;
  }

  const missingChunk = () => Promise.reject(new TypeError('Importing a module script failed.'));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  /** Vite's preload helper: announce the failure, rethrow unless a listener prevents it. */
  function failingPreload(seen: Event[]) {
    return async () => {
      const event = new Event('vite:preloadError', { cancelable: true });
      seen.push(event);
      window.dispatchEvent(event);
      if (!event.defaultPrevented) throw new TypeError('Unable to preload CSS for /assets/Settings-abc.css');
      return Stub;
    };
  }

  it('reloads to the intended route when its chunk is gone', async () => {
    const { deps } = makeDeps();
    makeRouter(missingChunk);
    installStaleBundleRecovery(router, deps);
    await router.push('/');

    await router.push('/instellingen').catch(() => {});
    await settle();

    expect(deps.assign).toHaveBeenCalledWith('/instellingen');
  });

  it('reloads to the pending route when a preload fails during navigation', async () => {
    const { deps } = makeDeps();
    const events: Event[] = [];
    makeRouter(failingPreload(events));
    installStaleBundleRecovery(router, deps);
    await router.push('/');

    await router.push('/instellingen?tab=account').catch(() => {});
    await settle();

    expect(deps.assign).toHaveBeenCalledWith('/instellingen?tab=account');
    expect(events[0]?.defaultPrevented).toBe(false);
  });

  it('stays on the current page and says why when the server cannot be reached', async () => {
    const { deps } = makeDeps({
      fetchIndex: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    });
    makeRouter(missingChunk);
    installStaleBundleRecovery(router, deps);
    await router.push('/');

    await router.push('/instellingen').catch(() => {});
    await settle();

    expect(deps.assign).not.toHaveBeenCalled();
    expect(router.currentRoute.value.fullPath).toBe('/');
    expect(deps.notifier.add).toHaveBeenCalledWith(
      expect.objectContaining({ id: OFFLINE_NOTIFICATION_ID, sticky: true }),
    );

    deps.notifier.remove.mockClear();
    window.dispatchEvent(new Event('online'));
    expect(deps.notifier.remove).toHaveBeenCalledWith(OFFLINE_NOTIFICATION_ID);
  });

  it('does not fetch or reload when the browser reports it is offline', async () => {
    const { deps } = makeDeps({ isOnline: () => false });
    makeRouter(missingChunk);
    installStaleBundleRecovery(router, deps);
    await router.push('/');

    await router.push('/instellingen').catch(() => {});
    await settle();

    expect(deps.fetchIndex).not.toHaveBeenCalled();
    expect(deps.assign).not.toHaveBeenCalled();
  });

  it('opens the page on the next click once back online', async () => {
    const { deps } = makeDeps();
    let online = false;
    makeRouter(() => (online ? Promise.resolve(Stub) : missingChunk()));
    installStaleBundleRecovery(router, { ...deps, isOnline: () => online });
    await router.push('/');
    await router.push('/instellingen').catch(() => {});
    await settle();

    // No `online` event: behind a captive portal the browser never sends one.
    deps.notifier.remove.mockClear();
    online = true;
    await router.push('/instellingen');

    expect(router.currentRoute.value.fullPath).toBe('/instellingen');
    expect(deps.assign).not.toHaveBeenCalled();
    expect(deps.notifier.remove).toHaveBeenCalledWith(OFFLINE_NOTIFICATION_ID);
  });

  it('does not reload a build that is current, but says the page failed', async () => {
    const { deps } = makeDeps({
      fetchIndex: vi.fn(async () => '<script type="module" src="/assets/index-old.js"></script>'),
    });
    makeRouter(missingChunk);
    installStaleBundleRecovery(router, deps);
    await router.push('/');

    await router.push('/instellingen').catch(() => {});
    await settle();

    expect(deps.assign).not.toHaveBeenCalled();
    expect(router.currentRoute.value.fullPath).toBe('/');
    expect(deps.notifier.add).toHaveBeenCalledWith(expect.objectContaining({ variant: 'critical' }));
  });

  it('reloads a current build when the chunk first failed offline', async () => {
    const { deps } = makeDeps({
      fetchIndex: vi.fn(async () => '<script type="module" src="/assets/index-old.js"></script>'),
    });
    let online = false;
    makeRouter(missingChunk);
    installStaleBundleRecovery(router, { ...deps, isOnline: () => online });
    await router.push('/');
    await router.push('/instellingen').catch(() => {});
    await settle();
    expect(deps.assign).not.toHaveBeenCalled();

    online = true;
    await router.push('/instellingen').catch(() => {});
    await settle();

    expect(deps.assign).toHaveBeenCalledWith('/instellingen');
  });

  it('does not reuse the target of a failed navigation for a later preload error', async () => {
    const { deps, advance } = makeDeps();
    makeRouter(missingChunk);
    installStaleBundleRecovery(router, deps);
    await router.push('/');
    await router.push('/instellingen').catch(() => {});
    await settle();

    advance(60_000);
    window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
    await settle();

    expect(deps.assign).toHaveBeenLastCalledWith('/');
  });

  it('leaves unrelated navigation errors alone', async () => {
    const { deps } = makeDeps();
    makeRouter(() => Promise.reject(new Error('boom')));
    installStaleBundleRecovery(router, deps);
    await router.push('/');

    await router.push('/instellingen').catch(() => {});

    expect(deps.assign).not.toHaveBeenCalled();
  });

  async function returnToForeground() {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('swaps to a newer deploy on the next route change after returning to the app', async () => {
    const { deps, advance } = makeDeps();
    makeRouter(async () => Stub);
    installStaleBundleRecovery(router, deps);
    await router.push('/');

    advance(10 * 60_000);
    await returnToForeground();
    expect(deps.fetchIndex).toHaveBeenCalledTimes(1);

    await router.push('/leeslijst');
    expect(deps.assign).toHaveBeenCalledWith('/leeslijst');
    expect(router.currentRoute.value.fullPath).toBe('/');
  });

  it('reloads on a preload error at once, and cancels the throw, when a newer build is known', async () => {
    const { deps, advance } = makeDeps();
    makeRouter(async () => Stub);
    installStaleBundleRecovery(router, deps);
    await router.push('/');
    advance(10 * 60_000);
    await returnToForeground();

    const event = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(event);

    expect(deps.assign).toHaveBeenCalledWith('/');
    expect(event.defaultPrevented).toBe(true);
  });

  it('does not check again within a few minutes, nor reload when the build is current', async () => {
    const { deps, advance } = makeDeps({
      fetchIndex: vi.fn(async () => '<script type="module" src="/assets/index-old.js"></script>'),
    });
    makeRouter(async () => Stub);
    installStaleBundleRecovery(router, deps);
    await router.push('/');

    await returnToForeground();
    expect(deps.fetchIndex).not.toHaveBeenCalled();

    advance(10 * 60_000);
    await returnToForeground();
    expect(deps.fetchIndex).toHaveBeenCalledTimes(1);

    await router.push('/leeslijst');
    expect(deps.assign).not.toHaveBeenCalled();
    expect(router.currentRoute.value.fullPath).toBe('/leeslijst');
  });

  describe('a chunk the page can do without', () => {
    /** As Vite does it: the event carries the error the importer gets next. */
    function announceAndReject(): Promise<never> {
      const error = new TypeError('Importing a module script failed.');
      window.dispatchEvent(
        Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: error }),
      );
      return Promise.reject(error);
    }

    it('does not reload or warn when it is gone, and swaps builds on the next route change', async () => {
      const { deps } = makeDeps();
      makeRouter(async () => Stub);
      installStaleBundleRecovery(router, deps);
      await router.push('/');

      expect(await importQuietly(async () => announceAndReject())).toBe(false);
      await settle();
      await settle();
      expect(deps.assign).not.toHaveBeenCalled();
      expect(deps.notifier.add).not.toHaveBeenCalled();

      await router.push('/leeslijst');
      expect(deps.assign).toHaveBeenCalledWith('/leeslijst');
    });

    it('lets a later failure reload a current build when it first failed offline', async () => {
      const { deps } = makeDeps({
        fetchIndex: vi.fn(async () => '<script type="module" src="/assets/index-old.js"></script>'),
      });
      let online = false;
      makeRouter(async () => Stub);
      installStaleBundleRecovery(router, { ...deps, isOnline: () => online });
      await router.push('/');
      await importQuietly(async () => announceAndReject());
      await settle();
      await settle();

      online = true;
      await announceAndReject().catch(() => {});
      await settle();
      expect(deps.assign).toHaveBeenCalledWith('/');
    });

    it('still recovers from another chunk that fails meanwhile', async () => {
      const { deps } = makeDeps();
      makeRouter(async () => Stub);
      installStaleBundleRecovery(router, deps);
      await router.push('/');

      let finish = (): void => {};
      const quiet = importQuietly(() => new Promise<void>((resolve) => (finish = resolve)));
      await announceAndReject().catch(() => {});
      await settle();
      await settle();
      finish();

      expect(await quiet).toBe(true);
      expect(deps.assign).toHaveBeenCalledWith('/');
    });
  });
});
