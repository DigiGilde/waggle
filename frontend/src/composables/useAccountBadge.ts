import { computed, type ComputedRef } from 'vue';

import { useAccounts } from '../api/hooks';
import type { Card } from '../types/api';

export interface ServerCrumb {
  label: string;
  url: string;
}

/** Returns the owning account's label + web URL, but only when 2+ servers
 *  are connected. With 0-1 servers returns null so callers can skip the crumb. */
export function useAccountBadge(cardGetter: () => Card): ComputedRef<ServerCrumb | null> {
  const accounts = useAccounts();
  return computed(() => {
    const all = accounts.data.value?.accounts ?? [];
    const connected = all.filter((a) => a.provider === 'mattermost' && a.connected);
    if (connected.length <= 1) return null;
    const accountId = cardGetter().account_id;
    if (!accountId) return null;
    const match = all.find((a) => a.id === accountId);
    if (!match) return null;
    const url = match.base_url.replace(/\/api\/v\d+\/?$/, '').replace(/\/$/, '');
    return { label: match.label, url };
  });
}
