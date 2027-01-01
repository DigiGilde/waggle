/**
 * One question asked of every connected Mattermost account, for a page that
 * shows all of them at once: what came back, and which accounts failed.
 */
import { computed, type ComputedRef } from 'vue';

import { useQueries, type QueryObserverResult } from '@tanstack/vue-query';

import type { AccountStatusResponse } from '../types/api';
import { useMattermostAccounts } from './hooks';

export interface AccountError {
  accountId: string;
  label: string;
  error: Error;
}

export interface PerAccountState {
  /** No connected Mattermost account at all - distinct from a fetch failure. */
  hasNoAccount: boolean;
  /** Nothing has resolved yet for any connected account. */
  isLoading: boolean;
  /** Every connected account's fetch failed. What is there is stale or empty. */
  isAllFailed: boolean;
  /** One error per account that failed, whether or not others succeeded. */
  accountErrors: AccountError[];
  refetch: () => void;
}

interface PerAccountItems<Item> extends PerAccountState {
  /** The connected accounts, in account order - also those without an answer. */
  accounts: AccountStatusResponse[];
  /** Of every account that answered, in account order. */
  items: Item[];
  hasAnswer: boolean;
  /** The accounts that have neither data nor an error yet. */
  pendingAccountIds: string[];
}

interface AccountQuery<T> {
  queryKey: readonly unknown[];
  queryFn: () => Promise<T>;
  staleTime: number;
  gcTime?: number;
  refetchInterval?: number;
  refetchOnWindowFocus?: boolean;
  retry?: (failureCount: number, error: Error) => boolean;
}

export function usePerAccount<T, Item>(
  query: (accountId: string) => AccountQuery<T>,
  toItems: (data: T, account: AccountStatusResponse) => Item[],
): ComputedRef<PerAccountItems<Item>> {
  const { mattermostAccounts, isLoading: accountsLoading } = useMattermostAccounts();
  const connected = computed(() => mattermostAccounts.value.filter((a) => a.connected));

  const combined = useQueries({
    queries: computed(() => connected.value.map((a) => query(a.id))),
    combine: (results: QueryObserverResult<T, Error>[]) => {
      // Made in here: Vue Query then hands back the object it had for every item
      // a poll did not change, and only the rows that did change are drawn again.
      const items: Item[] = [];
      let hasAnswer = false;
      const accountErrors: AccountError[] = [];
      const pendingAccountIds: string[] = [];
      results.forEach((r, i) => {
        const account = connected.value[i];
        if (!account) return;
        // Independently of `data`: Vue Query keeps the last successful payload
        // across a failing poll, so an account can have both. Rendering that
        // payload without its error would present stale state as live.
        if (r.isError) {
          accountErrors.push({ accountId: account.id, label: account.label, error: r.error });
        }
        if (r.data) {
          hasAnswer = true;
          items.push(...toItems(r.data, account));
        } else if (!r.isError) {
          pendingAccountIds.push(account.id);
        }
      });
      return {
        items,
        hasAnswer,
        accountErrors,
        pendingAccountIds,
        refetch: () => results.forEach((r) => r.refetch()),
      };
    },
  });

  return computed(() => {
    const c = combined.value;
    const hasConnected = connected.value.length > 0;
    return {
      ...c,
      accounts: connected.value,
      hasNoAccount: !accountsLoading.value && !hasConnected,
      isLoading:
        accountsLoading.value ||
        (hasConnected && !c.hasAnswer && c.pendingAccountIds.length > 0),
      isAllFailed: hasConnected && c.accountErrors.length === connected.value.length,
    };
  });
}
