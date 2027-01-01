/**
 * The choice between servers on a page that lists them all: "Alle servers" or
 * one of them, remembered per browser and shared by every such page.
 */
import { computed, ref, useId } from 'vue';

import { loadServerTab, saveServerTab } from '../lib/serverTab';

export function useServerTabs(accounts: () => readonly { id: string; label: string }[]) {
  // With one server there is nothing to choose between: no tab bar at all.
  const showTabs = computed(() => accounts().length > 1);

  // `null` is "Alle servers". A stored server that is no longer linked falls
  // back to it without being forgotten: the accounts are still loading on the
  // first render too.
  const chosen = ref<string | null>(loadServerTab());
  const activeId = computed(() =>
    showTabs.value && accounts().some((a) => a.id === chosen.value) ? chosen.value : null,
  );

  function choose(accountId: string | null): void {
    chosen.value = accountId;
    saveServerTab(accountId);
  }

  const idPrefix = useId();
  const tabId = (accountId: string | null): string => `${idPrefix}-tab-${accountId ?? 'all'}`;
  const panelId = `${idPrefix}-panel`;

  const tabs = computed(() =>
    [{ id: null, label: 'Alle servers' }, ...accounts()].map((a) => ({
      accountId: a.id,
      label: a.label,
      domId: tabId(a.id),
      current: activeId.value === a.id,
    })),
  );

  /** For the element the tabs switch. */
  const panelAttrs = computed(() =>
    showTabs.value
      ? { id: panelId, role: 'tabpanel', 'aria-labelledby': tabId(activeId.value) }
      : {},
  );

  return { showTabs, activeId, choose, tabs, panelId, panelAttrs };
}
