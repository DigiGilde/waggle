/**
 * Most-recently-mentioned usernames, persisted per browser. Drives the
 * bare-`@` prefill: recents that are members of the current channel are
 * surfaced first. Username-only; display data comes from the channel-scoped
 * fetch so a renamed/left user never shows stale info.
 */
const KEY = 'waggle:recent-mentions';
const MAX = 20;

export function readRecentMentions(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((u): u is string => typeof u === 'string') : [];
  } catch {
    return [];
  }
}

export function recordRecentMention(username: string): void {
  if (!username) return;
  try {
    const next = [username, ...readRecentMentions().filter((u) => u !== username)].slice(0, MAX);
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* localStorage unavailable (private mode / quota) - prefill just stays empty */
  }
}

/**
 * Order a channel-scoped candidate list for the bare-`@` prefill: recents
 * (in recency order) first, then the rest in their incoming order, capped.
 */
export function orderByRecent<T extends { username: string }>(items: T[], cap = 8): T[] {
  const recent = readRecentMentions();
  const rank = new Map(recent.map((u, i) => [u, i]));
  const isRecent = (it: T) => rank.has(it.username);
  const recents = items.filter(isRecent).sort((a, b) => rank.get(a.username)! - rank.get(b.username)!);
  const rest = items.filter((it) => !isRecent(it));
  return [...recents, ...rest].slice(0, cap);
}
