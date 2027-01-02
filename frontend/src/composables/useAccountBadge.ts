import { computed, type ComputedRef } from 'vue';

import { useAccounts } from '../api/hooks';
import type { AccountStatusResponse, Card } from '../types/api';

export interface ServerCrumb {
  label: string;
  url: string;
}

/** The owning account's label + web URL, but only when 2+ servers are
 *  connected. With 0-1 servers returns null so callers can skip the crumb.
 *  Pure variant for pages that resolve the crumb per row inside a computed. */
export function serverCrumbFor(accounts: AccountStatusResponse[], card: Card): ServerCrumb | null {
  const connected = accounts.filter((a) => a.provider === 'mattermost' && a.connected);
  if (connected.length <= 1) return null;
  if (!card.account_id) return null;
  const match = accounts.find((a) => a.id === card.account_id);
  if (!match) return null;
  const url = match.base_url.replace(/\/api\/v\d+\/?$/, '').replace(/\/$/, '');
  return { label: match.label, url };
}

export function useAccountBadge(cardGetter: () => Card | undefined): ComputedRef<ServerCrumb | null> {
  const accounts = useAccounts();
  return computed(() => {
    const card = cardGetter();
    return card ? serverCrumbFor(accounts.data.value?.accounts ?? [], card) : null;
  });
}
