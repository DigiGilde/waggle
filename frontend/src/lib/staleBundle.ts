import type { Router } from 'vue-router';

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

export async function isNewerBuildDeployed(
  currentEntry: string | null,
  fetchIndex: () => Promise<string>,
): Promise<boolean> {
  if (!currentEntry) return false;
  try {
    const deployed = entryScriptOf(await fetchIndex());
    return deployed !== null && deployed !== currentEntry;
  } catch {
    return false;
  }
}

export interface RecoveryDeps extends ReloadDeps {
  runningEntry: () => string | null;
  fetchIndex: () => Promise<string>;
}

const browserRecoveryDeps: RecoveryDeps = {
  ...browserDeps,
  runningEntry: () =>
    document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute('src') ?? null,
  fetchIndex: async () => (await fetch('/', { cache: 'no-store' })).text(),
};

export function installStaleBundleRecovery(
  router: Router,
  deps: RecoveryDeps = browserRecoveryDeps,
): void {
  let pendingTarget: string | null = null;
  let newerBuild = false;

  router.beforeEach((to, from) => {
    // Swap the running build for the deployed one on the next route change,
    // never under the user's hands (an open composer would lose its text).
    if (newerBuild && from.matched.length > 0 && reloadOnce(to.fullPath, deps)) return false;
    pendingTarget = to.fullPath;
    return true;
  });
  router.afterEach(() => {
    pendingTarget = null;
  });

  window.addEventListener('vite:preloadError', (event) => {
    const target = pendingTarget ?? router.currentRoute.value.fullPath;
    if (reloadOnce(target, deps)) event.preventDefault();
  });
  router.onError((error, to) => {
    pendingTarget = null;
    if (isChunkLoadError(error)) reloadOnce(to.fullPath, deps);
  });

  const currentEntry = deps.runningEntry();
  let lastCheck = deps.now();
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || newerBuild) return;
    if (deps.now() - lastCheck < CHECK_INTERVAL_MS) return;
    lastCheck = deps.now();
    newerBuild = await isNewerBuildDeployed(currentEntry, deps.fetchIndex);
  });
}
