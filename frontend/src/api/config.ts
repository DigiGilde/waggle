import type { ClientConfig } from '../types/api';

import { api } from './client';

export function getClientConfig(): Promise<ClientConfig> {
  return api.get<ClientConfig>('/api/config', { skipAuthRedirect: true });
}

export function switchDevUser(key: string): Promise<{ user: string }> {
  return api.post<{ user: string }>('/api/auth/dev-switch', { user: key });
}

/** Clear all seen one-time hints so onboarding shows again. Authenticated, but
 * only surfaced in the dev build (see DevUserSwitcher). */
export function resetOnboardingHints(): Promise<unknown> {
  return api.post('/api/settings/hints-reset', {});
}

const DEV_BUILD = import.meta.env.DEV || import.meta.env.VITE_DEV_LOGIN === '1';

/** Dev-only: wind the release-notes watermark back past every shipped note, so
 * the banner returns with all of them. The column takes CalVer, so there is no
 * "never seen" value to send.
 *
 * The guard is load-bearing. The other dev helpers here are inert in
 * production because their routes live in `backend/devtools/` and 404 there;
 * this one writes through the real settings endpoint, so it has to be cut at
 * build time instead. Both flags are statically replaced, so the body drops
 * out of a production bundle. */
export function resetReleaseNotes(): Promise<unknown> {
  if (!DEV_BUILD) return Promise.resolve();
  return api.put('/api/settings', { last_seen_release: '2000.1.1' });
}

/** Dev-only: clear the current synthetic user's terms so /welkom shows again. */
export function resetDevTerms(): Promise<unknown> {
  return api.post('/api/auth/dev-reset-terms', {});
}
