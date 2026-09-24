import { computed, type ComputedRef, type Ref } from 'vue';

import { useResolvedMentions } from '../api/mentions';
import { extractMentionUsernames, type MentionMap } from '../lib/mentions';
import { readResolvedMentions } from '../lib/mentionCache';
import { mentionUrl, type MmScheme } from '../lib/mmLinks';
import { useMentionPopover, type MentionPopoverState } from './useMentionPopover';

interface MentionSource {
  accountId: () => string | null | undefined;
  channelId: () => string | null | undefined;
  texts: () => Array<string | null | undefined>;
  permalink: () => string | null | undefined;
  scheme: () => MmScheme;
}

/**
 * The `MentionMap` for the `@username` tokens in one channel's messages, to
 * hand `renderSafeMarkdown`. Addressed by account + channel, so a saved card
 * and a Postvak row resolve the same way. Cached users render on first paint;
 * only the missing ones are fetched. Getters so it tracks reactive sources.
 */
export function useMentionMap(opts: MentionSource): ComputedRef<MentionMap> {
  const names = computed(() => {
    const set = new Set<string>();
    for (const t of opts.texts()) {
      if (t) for (const n of extractMentionUsernames(t)) set.add(n);
    }
    return [...set];
  });

  const split = computed(() =>
    readResolvedMentions(opts.channelId(), names.value),
  );
  const missing = computed(() => split.value.missing);

  const resolved = useResolvedMentions(
    opts.accountId() || '',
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

/**
 * `useMentionMap` plus the click-to-open profile card: `bind` the container
 * the messages sit in and render `MentionProfilePopover` from `popover`.
 */
export function useMessageMentions(opts: MentionSource): {
  mentions: ComputedRef<MentionMap>;
  popover: Ref<MentionPopoverState | null>;
  bind: (el: unknown) => void;
  close: () => void;
} {
  const mentions = useMentionMap(opts);
  return { mentions, ...useMentionPopover(() => mentions.value) };
}
