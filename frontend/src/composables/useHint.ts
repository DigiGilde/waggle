import { computed, type ComputedRef } from 'vue';

import { useMarkHintSeen, useSettings } from '../api/hooks';

/**
 * One-time hint state, backed by the server (settings.hints_seen). `active` is
 * only true once the settings query has loaded, so an already-seen hint never
 * flashes before we know better.
 */
export function useHint(key: string): { active: ComputedRef<boolean>; dismiss: () => void } {
  const settings = useSettings();
  const mark = useMarkHintSeen();

  const active = computed(
    () => settings.isSuccess.value && !(settings.data.value?.hints_seen ?? []).includes(key),
  );

  function dismiss() {
    if (active.value) mark.mutate(key);
  }

  return { active, dismiss };
}
