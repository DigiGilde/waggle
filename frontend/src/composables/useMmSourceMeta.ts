import { computed, type ComputedRef } from 'vue';

import type { CardContentLookup } from '../api/cardContent';
import { channelTargetFromContent, channelTargetLabel } from '../lib/channelLabel';
import { toMmUrl, type MmScheme } from '../lib/mmLinks';
import type { Card, CardContent, MattermostSourceData } from '../types/api';

export interface MmSourceMeta {
  /** Raw typed source-data (refs only), for callers that need the ids. */
  sd: MattermostSourceData;
  /** Live message payload, or undefined while it loads / when it is gone. */
  content: CardContent | undefined;
  /** The post is gone from Mattermost: render a tombstone, keep the actions. */
  isMissing: boolean;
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
 * Single source of truth for "one card -> display fields", shared between the
 * inbox and reading-list rows. Refs (channel name, permalink, thread) come off
 * the card; author, team and timestamp come from the content query, so they
 * are empty until it lands.
 *
 * Pass getters so the result tracks reactive props/refs without callers
 * having to wrap them in computed() at the call site.
 */
export function useMmSourceMeta(
  cardGetter: () => Card,
  schemeGetter: () => MmScheme,
  lookupGetter: () => CardContentLookup,
): ComputedRef<MmSourceMeta> {
  return computed(() => {
    const card = cardGetter();
    const sd = card.source_data;
    const content = lookupGetter().content(card.id);
    const isDm = content?.channel_type === 'D';
    return {
      sd,
      content,
      isMissing: lookupGetter().isMissing(card.id),
      team: content?.team_name || null,
      channel: channelTargetLabel(channelTargetFromContent(content, sd.channel_name)) ?? '',
      isDm,
      isThread: !!sd.thread_root_id,
      author: content?.author_display_name || content?.author_username || '',
      authorId: content?.author_id || null,
      postedAt: content?.posted_at || null,
      href: sd.permalink ? toMmUrl(sd.permalink, schemeGetter()) : null,
    };
  });
}
