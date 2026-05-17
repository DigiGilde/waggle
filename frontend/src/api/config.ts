import { api } from './client';

export interface ClientConfig {
  dev_login_available: boolean;
}

export function getClientConfig(): Promise<ClientConfig> {
  return api.get<ClientConfig>('/api/config', { skipAuthRedirect: true });
}
