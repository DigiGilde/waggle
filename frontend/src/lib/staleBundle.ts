import type { Router } from 'vue-router';

import { notificationBus } from '../components/notifications';

const RELOAD_KEY = 'waggle:stale-bundle-reload-at';
const RELOAD_GUARD_MS = 10_000;
const CHECK_INTERVAL_MS = 5 * 60_000;

const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i, // Chromium
  /error loading dynamically imported module/i, // Firefox
  /importing a module script failed/i, // Safari
  /unable to preload css/i, // Vite's CSS preload
];

export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

/** Failures whose importer carries on without the chunk. */
const tolerated = new WeakSet<object>();
let quietImports = 0;

/**
 * Import a chunk the page can do without. A failure resolves to false and
 * neither reloads the page nor shows a message.
 */
export async function importQuietly(load: () => Promise<unknown>): Promise<boolean> {
  quietImports += 1;
  try {
    await load();
    return true;
  } catch (error) {
    if (error instanceof Object) tolerated.add(error);
    return false;
  } finally {
    quietImports -= 1;
  }
}

export interface ReloadDeps {
  storage: () => Storage;
  now: () => number;
  assign: (url: string) => void;
}

const browserDeps: ReloadDeps = {
  storage: () => window.sessionStorage,
  now: () => Date.now(),
  assign: (url) => window.location.assign(url),
};

/**
 * Load `target` as a full page, unless that already happened moments ago: a
 * chunk that is still missing after a fresh load is a broken deploy, and
 * reloading again would loop. Without storage to record the attempt there is
 * no guard, so nothing is reloaded either.
 */
export function reloadOnce(target: string, deps: ReloadDeps = browserDeps): boolean {
  try {
    const storage = deps.storage();
    const last = Number(storage.getItem(RELOAD_KEY));
    if (last && deps.now() - last < RELOAD_GUARD_MS) return false;
    storage.setItem(RELOAD_KEY, String(deps.now()));
  } catch {
    return false;
  }
  deps.assign(target);
  return true;
}

const ENTRY_SCRIPT = /<script[^>]*type="module"[^>]*src="([^"]+)"/;

export function entryScriptOf(html: string): string | null {
  return ENTRY_SCRIPT.exec(html)?.[1] ?? null;
}

export type DeployedBuild = 'newer' | 'current' | 'unreachable';

/**
 * `unreachable` covers a page without an entry script too: a proxy's error
 * page, or a server that is down. `navigator.onLine` can only rule the fetch
 * out, not in: it reads true behind a captive portal or a dead VPN.
 */
export async function deployedBuild(
  currentEntry: string | null,
  fetchIndex: () => Promise<string>,
  isOnline: () => boolean = () => true,
): Promise<DeployedBuild> {
  if (!isOnline()) return 'unreachable';
  let deployed: string | null;
  try {
    deployed = entryScriptOf(await fetchIndex());
  } catch {
    return 'unreachable';
  }
  if (deployed === null) return 'unreachable';
  return currentEntry !== null && deployed !== currentEntry ? 'newer' : 'current';
}

export interface RecoveryDeps extends ReloadDeps {
  runningEntry: () => string | null;
  fetchIndex: () => Promise<string>;
  isOnline: () => boolean;
  notifier: Pick<typeof notificationBus, 'add' | 'remove'>;
}

export const OFFLINE_NOTIFICATION_ID = 'stale-bundle-offline';

const browserRecoveryDeps: RecoveryDeps = {
  ...browserDeps,
  runningEntry: () =>
    document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute('src') ?? null,
  fetchIndex: async () => (await fetch('/', { cache: 'no-store' })).text(),
  isOnline: () => navigator.onLine,
  notifier: notificationBus,
};

export function installStaleBundleRecovery(
  router: Router,
  deps: RecoveryDeps = browserRecoveryDeps,
): void {
  const currentEntry = deps.runningEntry();
  let pendingTarget: string | null = null;
  let newerBuild = false;

  router.beforeEach((to, from) => {
    // Swap the running build for the deployed one on the next route change,
    // never under the user's hands (an open composer would lose its text).
    if (newerBuild && from.matched.length > 0 && reloadOnce(to.fullPath, deps)) return false;
    pendingTarget = to.fullPath;
    return true;
  });
  router.afterEach((_to, _from, failure) => {
    pendingTarget = null;
    // `online` never fires behind a captive portal or a dead VPN.
    if (!failure) deps.notifier.remove(OFFLINE_NOTIFICATION_ID);
  });

  // A failed chunk alone does not tell a deploy from a lost connection, and
  // reloading offline lands on the browser's own error page.
  let failedOffline = false;
  async function recover(target: string): Promise<void> {
    const build = await deployedBuild(currentEntry, deps.fetchIndex, deps.isOnline);
    if (build !== 'unreachable') deps.notifier.remove(OFFLINE_NOTIFICATION_ID);
    if (build === 'newer') {
      reloadOnce(target, deps);
      return;
    }
    if (build === 'unreachable') {
      failedOffline = true;
      deps.notifier.add({
        id: OFFLINE_NOTIFICATION_ID,
        message: 'Geen verbinding. Probeer het opnieuw als je weer online bent.',
        variant: 'warning',
        sticky: true,
      });
      return;
    }
    // Same build, server reachable. Engines from before the 2026 module-map
    // change keep returning an earlier offline failure for that chunk, and
    // only a fresh load fetches it again; otherwise the deploy is broken.
    if (failedOffline && reloadOnce(target, deps)) return;
    deps.notifier.add({
      message: 'Deze pagina kon niet worden geladen. Probeer het later opnieuw.',
      variant: 'critical',
    });
  }

  window.addEventListener('online', () => deps.notifier.remove(OFFLINE_NOTIFICATION_ID));
  function onPreloadError(event: Event, duringNavigation: boolean): void {
    if (newerBuild) {
      if (reloadOnce(pendingTarget ?? router.currentRoute.value.fullPath, deps)) event.preventDefault();
      return;
    }
    // Inside a navigation the import rethrows into router.onError below.
    if (!duringNavigation) void recover(router.currentRoute.value.fullPath);
  }
  window.addEventListener('vite:preloadError', (event) => {
    const duringNavigation = pendingTarget !== null;
    if (quietImports === 0) {
      onPreloadError(event, duringNavigation);
      return;
    }
    // Vite fires this before the importer sees the error, so wait to learn whose it is.
    setTimeout(async () => {
      if (!tolerated.has(event.payload)) onPreloadError(event, duringNavigation);
      else if (!newerBuild) {
        const build = await deployedBuild(currentEntry, deps.fetchIndex, deps.isOnline);
        newerBuild = build === 'newer';
        if (build === 'unreachable') failedOffline = true;
      }
    });
  });
  router.onError((error, to) => {
    pendingTarget = null;
    if (isChunkLoadError(error)) void recover(to.fullPath);
  });

  let lastCheck = deps.now();
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || newerBuild) return;
    if (deps.now() - lastCheck < CHECK_INTERVAL_MS) return;
    lastCheck = deps.now();
    newerBuild = (await deployedBuild(currentEntry, deps.fetchIndex, deps.isOnline)) === 'newer';
  });
}
