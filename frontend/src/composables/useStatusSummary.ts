/** The status in a few words, for the menu item that leads to it. */
import { computed, type ComputedRef, type Ref } from 'vue';

import { useCurrentStatuses, usePlannedStatuses } from '../api/statuses';
import { emojiFromMattermostName, isCustomEmojiName } from '../lib/emojiLookup';

/** Every server is asked, and the menu is always there. */
const REFRESH_MS = 5 * 60_000;

export function useStatusSummary(enabled: Ref<boolean>): ComputedRef<string | undefined> {
  const current = useCurrentStatuses(enabled, REFRESH_MS);
  const planned = usePlannedStatuses(enabled);
  return computed(() => {
    const failed = (planned.data.value?.items ?? []).filter((p) => p.state === 'failed').length;
    if (failed > 0) return `${failed} niet gezet`;
    const status = current.data.value?.items.find((i) => i.status)?.status;
    if (!status) return undefined;
    // An image does not fit in a menu item's text.
    const glyph = status.emoji && !isCustomEmojiName(status.emoji) ? emojiFromMattermostName(status.emoji) : '';
    return `${glyph} ${status.text}`.trim() || 'Ingesteld';
  });
}
