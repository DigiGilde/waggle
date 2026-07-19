import { api } from './client';

export interface DevUser {
  key: string;
  name: string;
}

export interface ClientConfig {
  dev_login_available: boolean;
  /** Dev personas for the build-gated user-switcher. Absent in production
   * (the /api/config router is not even mounted there). */
  dev_users?: DevUser[];
}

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
