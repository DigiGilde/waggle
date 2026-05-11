import { computed, type ComputedRef } from 'vue';

import { toMmUrl, type MmScheme } from '../lib/mmLinks';
import type { Card, MattermostSourceData } from '../types/api';

export interface MmSourceMeta {
  /** Raw typed source-data, for callers that need fields not surfaced here. */
  sd: MattermostSourceData;
  team: string | null;
  channel: string;
  isDm: boolean;
  isThread: boolean;
  author: string;
  authorId: string | null;
  postedAt: string | null;
  /** Pre-resolved URL with the active scheme, or null when no permalink. */
  href: string | null;
}

/**
 * Single source of truth for "card.source_data -> display fields" mapping
 * shared between Focus (CardView) and Leeslijst (ReadingListRow). Both row
 * components used to derive these inline; centralising avoids the drift
 * we already saw between formatUntil/formatRelative implementations.
 *
 * Pass getters so the result tracks reactive props/refs without callers
 * having to wrap them in computed() at the call site.
 */
export function useMmSourceMeta(
  cardGetter: () => Card,
  schemeGetter: () => MmScheme,
): ComputedRef<MmSourceMeta> {
  return computed(() => {
    const sd = cardGetter().source_data as MattermostSourceData;
    const isDm = sd.channel_type === 'D';
    return {
      sd,
      team: sd.team_name || null,
      channel: isDm ? `@${sd.author_username}` : `#${sd.channel_name}`,
      isDm,
      isThread: !!sd.thread_root_id,
      author: sd.author_display_name || sd.author_username || '',
      authorId: sd.author_id ?? null,
      postedAt: sd.posted_at ?? null,
      href: sd.permalink ? toMmUrl(sd.permalink, schemeGetter()) : null,
    };
  });
}
