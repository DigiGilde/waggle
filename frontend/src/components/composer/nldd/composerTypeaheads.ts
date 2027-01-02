/** The composer's @-mention, ~channel and :shortcode lists for nldd-rich-text-editor's typeahead. */
import type { Typeahead, TypeaheadCandidate } from '@nldd/design-system/rich-text-editor';

import { getAllEmojiEntries, searchEmojiWithCustom, type EmojiEntry } from '../../../lib/emojiLookup';
import { mmAvatarUrl } from '../../../lib/mmLinks';
import { recentChannels, recentMentions } from '../../../lib/recentPicks';
import type {
  ChannelCandidate,
  ChannelSource,
  MentionCandidate,
  MentionSource,
} from '../../../types/api';
import { addRecent, loadRecents } from './emojiRecents';

const NAME_CHAR = '[\\p{L}\\p{M}\\p{N}_.+-]';
export const MENTION_QUERY = `${NAME_CHAR}*(?: ${NAME_CHAR}+)?`;
// Lower case only: an open list after kaomoji like `:D` would turn Enter into a pick.
export const EMOJI_QUERY = '[\\p{Ll}\\p{M}0-9_+-]*';
const MAX_INITIAL = 25;
const MAX_EMOJI = 100;

export interface ComposerTypeaheadOptions {
  mentions: MentionSource | null;
  channels: ChannelSource | null;
  /** Why `@` cannot produce candidates yet; `~` spans every team and needs no channel. */
  mentionUnavailableHint: string | null;
  /** The server's custom emoji names, read on every key so a late list is used; omit for unicode only. */
  customEmoji?: (() => readonly string[]) | null;
}

interface Pick {
  insert?: string;
  record: () => void;
}

const picks = new WeakMap<TypeaheadCandidate, Pick>();

function offer(candidate: TypeaheadCandidate, pick: Pick): TypeaheadCandidate {
  picks.set(candidate, pick);
  return candidate;
}

function insertOf(candidate: TypeaheadCandidate): string {
  return picks.get(candidate)?.insert ?? '';
}

/** Call with the candidate of a `typeahead` event. */
export function recordTypeaheadChoice(candidate: TypeaheadCandidate): void {
  picks.get(candidate)?.record();
}

// A rejected source makes the element close the list without a word.
function guarded<T>(fetch: (query: string) => Promise<T[]>) {
  const failed = new Set<string>();
  return {
    failed: (query: string) => failed.has(query),
    async fetch(query: string): Promise<T[]> {
      try {
        const items = await fetch(query);
        failed.delete(query);
        return items;
      } catch {
        failed.add(query);
        return [];
      }
    },
  };
}

export function mentionCandidate(user: MentionCandidate, accountId: string | null): TypeaheadCandidate {
  return offer(
    {
      id: user.id,
      // The element prefixes the trigger, so the row leads with what a pick inserts.
      text: user.username,
      supportingText: user.display_name || undefined,
      avatar: {
        // The avatar proxy answers 422 without account_id; initials instead.
        src: accountId ? mmAvatarUrl(user.id, accountId, user.avatar_version) : undefined,
        name: user.display_name || undefined,
      },
    },
    // No insert: NLDD's default writes `@` + text + a space, the plain
    // `@username` Mattermost notifies on.
    { record: () => recentMentions.record(user.username) },
  );
}

export function channelCandidate(channel: ChannelCandidate): TypeaheadCandidate {
  return offer(
    {
      id: channel.id,
      text: channel.display_name,
      supportingText: channel.same_team
        ? channel.reference
        : `${channel.team_display_name}, voegt een link in`,
      icon: channel.type === 'P' ? 'lock-closed' : 'globe',
    },
    {
      // `~slug` in the team posted in, the URL elsewhere; the backend decides.
      insert: `${channel.reference} `,
      record: () => recentChannels.record(channel.id),
    },
  );
}

export function emojiCandidate(entry: EmojiEntry, dutch?: string): TypeaheadCandidate {
  return offer(
    // The element prefixes the trigger, so this reads `:smile:`.
    { id: entry.shortcode, text: `${entry.shortcode}:`, symbol: entry.emoji, supportingText: dutch },
    { insert: `${entry.emoji} `, record: () => addRecent(entry.shortcode) },
  );
}

/** A custom emoji has no character to show (the element has no image slot), so
 *  the row says what it is; the pick writes `:name:`, which Mattermost renders. */
export function customEmojiCandidate(name: string): TypeaheadCandidate {
  return offer(
    { id: `custom:${name}`, text: `${name}:`, supportingText: 'Zelfgemaakte emoji' },
    { insert: `:${name}: `, record: () => addRecent(name) },
  );
}

/** What a bare `:` shows: recent emoji first, then the head of the full list.
 *  A recent that is no unicode emoji is a custom one, offered only `withCustom`. */
export function emojiStarterSet(withCustom = false): TypeaheadCandidate[] {
  const all = getAllEmojiEntries();
  const byShortcode = new Map(all.map((e) => [e.shortcode, e]));
  const seen = new Set<string>();
  const recents = loadRecents().flatMap((name) => {
    const entry = byShortcode.get(name);
    if (entry) {
      seen.add(entry.shortcode);
      return [emojiCandidate(entry)];
    }
    return withCustom ? [customEmojiCandidate(name)] : [];
  });
  const rest = all.filter((e) => !seen.has(e.shortcode)).map((e) => emojiCandidate(e));
  return [...recents, ...rest].slice(0, MAX_INITIAL);
}

export function composerTypeaheads(options: ComposerTypeaheadOptions): Typeahead[] {
  const { mentions, channels, mentionUnavailableHint, customEmoji } = options;
  const lists: Typeahead[] = [
    {
      trigger: ':',
      query: EMOJI_QUERY,
      source: (query) => {
        if (!query) return emojiStarterSet(!!customEmoji);
        return searchEmojiWithCustom(query, customEmoji?.() ?? [], MAX_EMOJI).map((m) =>
          m.kind === 'unicode' ? emojiCandidate(m.entry, m.dutch) : customEmojiCandidate(m.name),
        );
      },
      emptyText: () => null,
      insert: insertOf,
    },
  ];

  if (mentions) {
    const people = guarded(mentions.fetch);
    lists.push({
      trigger: '@',
      query: MENTION_QUERY,
      source: async (query) => {
        const found = await people.fetch(query);
        return (query ? found : recentMentions.order(found)).map((u) =>
          mentionCandidate(u, mentions.accountId),
        );
      },
      emptyText: (query) => {
        // Past a space it is a full name or the sentence going on; only a match tells.
        if (query.includes(' ')) return null;
        if (mentionUnavailableHint) return mentionUnavailableHint;
        if (people.failed(query)) return 'Personen konden niet worden geladen';
        return query
          ? 'Geen personen in dit kanaal gevonden'
          : 'Begin met typen om iemand te vinden in dit kanaal';
      },
    });
  }

  if (channels) {
    const found = guarded(channels.fetch);
    lists.push({
      trigger: '~',
      source: async (query) => {
        const items = await found.fetch(query);
        return (query ? items : recentChannels.order(items)).map(channelCandidate);
      },
      emptyText: (query) => {
        if (found.failed(query)) return 'Kanalen konden niet worden geladen';
        return query ? 'Geen kanalen gevonden' : 'Begin met typen om een kanaal te vinden';
      },
      insert: insertOf,
    });
  }

  return lists;
}
