/**
 * Most-recently-picked typeahead entries, persisted per browser. Drives the
 * bare-`@` and bare-`~` prefill. Only the key is stored; display data comes
 * from the fetch, so a renamed user or channel never shows stale info.
 *
 * People key on `username` (unique server-wide), channels on the channel `id`:
 * a slug is unique per team only, and the candidate list spans every team, so
 * two teams with a `random` would share one entry and hoist the wrong row.
 */
const MAX = 20;

export interface Recents<S> {
  read(): string[];
  record(key: string): void;
  /** Recents (in recency order) first, then the rest in incoming order, capped. */
  order<T extends S>(items: T[], cap?: number): T[];
}

function createRecents<S>(storageKey: string, keyOf: (item: S) => string): Recents<S> {
  function read(): string[] {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
      return Array.isArray(parsed) ? parsed.filter((u): u is string => typeof u === 'string') : [];
    } catch {
      return [];
    }
  }

  return {
    read,
    record(key: string): void {
      if (!key) return;
      try {
        const next = [key, ...read().filter((k) => k !== key)].slice(0, MAX);
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* localStorage unavailable (private mode / quota) - prefill just stays empty */
      }
    },
    order<T extends S>(items: T[], cap = 8): T[] {
      const rank = new Map(read().map((k, i) => [k, i]));
      const isRecent = (it: T) => rank.has(keyOf(it));
      const recents = items
        .filter(isRecent)
        .sort((a, b) => rank.get(keyOf(a))! - rank.get(keyOf(b))!);
      const rest = items.filter((it) => !isRecent(it));
      return [...recents, ...rest].slice(0, cap);
    },
  };
}

export const recentMentions = createRecents<{ username: string }>(
  'waggle:recent-mentions',
  (u) => u.username,
);

// Versioned key: entries written before this were slugs, which never match an
// id, so an old list ages out instead of hoisting a random channel.
export const recentChannels = createRecents<{ id: string }>(
  'waggle:recent-channels-v2',
  (c) => c.id,
);
