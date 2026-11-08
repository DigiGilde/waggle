/** The composer's @-mention, ~channel and :shortcode lists for nldd-text-editor's typeahead. */
import type { Typeahead, TypeaheadCandidate } from '@nldd/design-system/text-editor';

import { getAllEmojiEntries, searchEmojiByShortcode, type EmojiEntry } from '../../../lib/emojiLookup';
import { mmAvatarUrl } from '../../../lib/mmLinks';
import { recentChannels, recentMentions } from '../../../lib/recentPicks';
import type { ChannelCandidate, ChannelSource, MentionCandidate, MentionSource } from '../../../types/api';
import { addRecent, loadRecents } from './emojiRecents';

const NAME_CHAR = '[\\p{L}\\p{M}\\p{N}_.+-]';
export const MENTION_QUERY = `${NAME_CHAR}*(?: ${NAME_CHAR}+)?`;
// Lower case only: an open list after kaomoji like `:D` would turn Enter into a pick.
export const EMOJI_QUERY = '[a-z0-9_+-]*';
const MAX_INITIAL = 25;
const MAX_EMOJI = 100;

export interface ComposerTypeaheadOptions {
  mentions: MentionSource | null;
  channels: ChannelSource | null;
  /** Why `@` cannot produce candidates yet; `~` spans every team and needs no channel. */
  mentionUnavailableHint: string | null;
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

/** Call with the candidate of an `nldd-text-editor-typeahead` event. */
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

export function emojiCandidate(entry: EmojiEntry): TypeaheadCandidate {
  return offer(
    // The element prefixes the trigger, so this reads `:smile:`.
    { id: entry.shortcode, text: `${entry.shortcode}:`, symbol: entry.emoji },
    { insert: `${entry.emoji} `, record: () => addRecent(entry.shortcode) },
  );
}

/** What a bare `:` shows: recent emoji first, then the head of the full list. */
export function emojiStarterSet(): EmojiEntry[] {
  const all = getAllEmojiEntries();
  const byShortcode = new Map(all.map((e) => [e.shortcode, e]));
  const recents = loadRecents()
    .map((s) => byShortcode.get(s))
    .filter((e): e is EmojiEntry => !!e);
  const seen = new Set(recents.map((e) => e.shortcode));
  const rest = all.filter((e) => !seen.has(e.shortcode));
  return [...recents, ...rest].slice(0, MAX_INITIAL);
}

export function composerTypeaheads(options: ComposerTypeaheadOptions): Typeahead[] {
  const lists: Typeahead[] = [
    {
      trigger: ':',
      query: EMOJI_QUERY,
      source: (query) =>
        (query ? searchEmojiByShortcode(query, MAX_EMOJI) : emojiStarterSet()).map(emojiCandidate),
      emptyText: () => null,
      insert: insertOf,
    },
  ];

  const { mentions, channels, mentionUnavailableHint } = options;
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
