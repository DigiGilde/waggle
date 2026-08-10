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

/** Dev-only: clear the current synthetic user's terms so /welkom shows again. */
export function resetDevTerms(): Promise<unknown> {
  return api.post('/api/auth/dev-reset-terms', {});
}
