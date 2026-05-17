import { computed, type ComputedRef } from 'vue';

import { useResolvedMentions } from '../api/mentions';
import { extractMentionUsernames, type MentionMap } from '../lib/mentions';
import { readResolvedMentions } from '../lib/mentionCache';
import { mentionUrl, type MmScheme } from '../lib/mmLinks';

/**
 * Reactive `MentionMap` for a card's `@username` tokens. Serves cached
 * users synchronously (render on first paint, no reflow) and only fetches
 * the missing ones. Getters so it tracks reactive sources.
 */
export function useMessageMentions(opts: {
  cardId: () => string;
  channelId: () => string | null | undefined;
  texts: () => Array<string | null | undefined>;
  permalink: () => string | null | undefined;
  scheme: () => MmScheme;
}): ComputedRef<MentionMap> {
  const names = computed(() => {
    const set = new Set<string>();
    for (const t of opts.texts()) {
      if (t) for (const n of extractMentionUsernames(t)) set.add(n);
    }
    return [...set];
  });

  // Cached users render immediately; only `missing` is fetched.
  const split = computed(() =>
    readResolvedMentions(opts.channelId(), names.value),
  );
  const missing = computed(() => split.value.missing);

  const resolved = useResolvedMentions(
    opts.cardId(),
    opts.channelId() || '',
    missing,
  );

  return computed(() => {
    const permalink = opts.permalink();
    const scheme = opts.scheme();
    const users = { ...split.value.hit, ...(resolved.data.value ?? {}) };
    const map: MentionMap = {};
    for (const [key, u] of Object.entries(users)) {
      map[key] = {
        username: u.username,
        userId: u.user_id,
        displayName: u.display_name || u.username,
        position: u.position,
        avatarVersion: u.avatar_version,
        url: mentionUrl(permalink, u.username, scheme),
      };
    }
    return map;
  });
}
