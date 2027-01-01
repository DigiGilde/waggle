import type { QueryClient } from '@tanstack/vue-query';
import type { Router } from 'vue-router';

import { loadTextEditor } from '../components/composer/nldd/loadTextEditor';
import { loadDutchEmoji } from './dutchEmoji';

const RECHECK_MS = 250;
const MAX_WAIT_MS = 5_000;

// Safari has no requestIdleCallback.
function whenIdle(callback: () => void): void {
  if ('requestIdleCallback' in window) window.requestIdleCallback(callback, { timeout: 2_000 });
  else setTimeout(callback, 200);
}

/**
 * Fetch the editor and its Dutch emoji names once the first page behind the login
 * has its data, so they are usually there before someone types and never compete
 * with the page itself.
 */
export function preloadEditor(
  router: Pick<Router, 'afterEach'>,
  queryClient: Pick<QueryClient, 'isFetching'>,
  load: () => unknown = () => Promise.all([loadTextEditor(), loadDutchEmoji()]),
): void {
  const stop = router.afterEach((to, _from, failure) => {
    if (failure || !to.meta.requiresAuth) return;
    stop();
    const deadline = Date.now() + MAX_WAIT_MS;
    const check = (): void => {
      if (queryClient.isFetching() > 0 && Date.now() < deadline) setTimeout(() => whenIdle(check), RECHECK_MS);
      else load();
    };
    whenIdle(check);
  });
}
