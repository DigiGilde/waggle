import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';

import {
  entryScriptOf,
  installStaleBundleRecovery,
  isChunkLoadError,
  isNewerBuildDeployed,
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

describe('entryScriptOf / isNewerBuildDeployed', () => {
  const built = '<head><script type="module" crossorigin src="/assets/index-abc.js"></script></head>';

  it('reads the entry bundle from a built index.html', () => {
    expect(entryScriptOf(built)).toBe('/assets/index-abc.js');
    expect(entryScriptOf('<html></html>')).toBeNull();
  });

  it('reports a newer build only when the entry changed', async () => {
    expect(await isNewerBuildDeployed('/assets/index-old.js', async () => built)).toBe(true);
    expect(await isNewerBuildDeployed('/assets/index-abc.js', async () => built)).toBe(false);
    expect(await isNewerBuildDeployed(null, async () => built)).toBe(false);
  });

  it('treats a failed or unparseable fetch as nothing new', async () => {
    const offline = async () => {
      throw new TypeError('Load failed');
    };
    expect(await isNewerBuildDeployed('/assets/index-old.js', offline)).toBe(false);
    expect(await isNewerBuildDeployed('/assets/index-old.js', async () => 'bad gateway')).toBe(false);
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

  it('reloads to the intended route when its chunk is gone', async () => {
    const { deps } = makeDeps();
    makeRouter(() =>
      Promise.reject(new TypeError('Importing a module script failed.')),
    );
    installStaleBundleRecovery(router, deps);
    await router.push('/');

    await router.push('/instellingen').catch(() => {});

    expect(deps.assign).toHaveBeenCalledWith('/instellingen');
  });

  it('reloads to the pending route on vite:preloadError and cancels the throw', async () => {
    const { deps } = makeDeps();
    let event: Event | undefined;
    makeRouter(async () => {
      event = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(event);
      return Stub;
    });
    installStaleBundleRecovery(router, deps);
    await router.push('/');

    await router.push('/instellingen?tab=account');

    expect(deps.assign).toHaveBeenCalledWith('/instellingen?tab=account');
    expect(event?.defaultPrevented).toBe(true);
  });

  it('does not reuse the target of a failed navigation for a later preload error', async () => {
    const { deps, advance } = makeDeps();
    makeRouter(() =>
      Promise.reject(new TypeError('Importing a module script failed.')),
    );
    installStaleBundleRecovery(router, deps);
    await router.push('/');
    await router.push('/instellingen').catch(() => {});

    advance(60_000);
    window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));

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
});
