import type { RouteLocationNormalized, RouteLocationRaw } from 'vue-router';

import { api, ApiError } from '../api/client';

export const RETURN_TO_KEY = 'waggle:return-to';

// Only a link to one concept: it comes from outside Waggle, so the user cannot
// click their way back to it. sessionStorage survives the same-tab round trip
// through Keycloak.
const RETURNABLE = /^\/concept-berichten\?bericht=[0-9a-f-]{36}$/;

/** Keep a link to a concept for after login and the terms page. */
export function rememberReturnTo(fullPath: string): void {
  const withoutHash = fullPath.split('#')[0];
  if (RETURNABLE.test(withoutHash)) sessionStorage.setItem(RETURN_TO_KEY, withoutHash);
}

function takeReturnTo(): string | null {
  const stored = sessionStorage.getItem(RETURN_TO_KEY);
  if (stored === null) return null;
  sessionStorage.removeItem(RETURN_TO_KEY);
  return RETURNABLE.test(stored) ? stored : null;
}

/**
 * Redirect to /inloggen when not authenticated, to /welkom when the terms are
 * not accepted yet. /welkom only exists to accept them: once accepted it goes
 * home to the Postvak, which is also where the first-run tour lives.
 */
export function makeAuthGuard(onServerError: () => void) {
  return async (to: RouteLocationNormalized): Promise<true | RouteLocationRaw> => {
    if (!to.meta.requiresAuth) return true;
    try {
      const me = await api.get<{ authenticated: boolean; terms_accepted?: boolean }>(
        '/api/auth/me',
        { skipAuthRedirect: true },
      );
      if (!me.authenticated) {
        rememberReturnTo(to.fullPath);
        return { name: 'login' };
      }
      if (!me.terms_accepted) {
        if (to.name === 'welkom') return true;
        rememberReturnTo(to.fullPath);
        return { name: 'welkom' };
      }
      const back = takeReturnTo();
      if (back && back !== to.fullPath) return back;
      if (to.name === 'welkom') return { name: 'postvak' };
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) {
        rememberReturnTo(to.fullPath);
        return { name: 'login' };
      }
      // Unreachable or failing is not logged out: the API still checks the
      // session. Refetching `me` puts a server error in BackendStatusBanner.
      if (error instanceof ApiError) onServerError();
      return true;
    }
  };
}
