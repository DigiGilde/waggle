/**
 * Most-recently-used emoji tracker. Persists to localStorage so the dropdown
 * can surface a user's preferred emoji at the top - both on the bare `:`
 * trigger and within filtered search results.
 *
 * Design notes:
 * - MRU (no frequency weighting). Simpler, predictable; matches Slack/Discord
 *   "frequently used" behaviour for low-volume users.
 * - localStorage-only. Single-user app, no server-side state needed. Loss on
 *   browser-clear is acceptable (user re-trains within a few uses).
 * - Stored as JSON array of shortcodes (most-recent-first), capped at
 *   MAX_RECENTS to keep storage bounded.
 */

const STORAGE_KEY = 'waggle:emoji-recents';
const MAX_RECENTS = 25;

export function loadRecents(): string[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is string => typeof s === 'string').slice(0, MAX_RECENTS);
  } catch {
    return [];
  }
}

export function addRecent(shortcode: string): void {
  if (typeof localStorage === 'undefined') return;
  if (!shortcode) return;
  try {
    const current = loadRecents();
    const filtered = current.filter((s) => s !== shortcode);
    filtered.unshift(shortcode);
    const trimmed = filtered.slice(0, MAX_RECENTS);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Storage quota, private-mode quirks, etc. - silent fallback: the
    // feature degrades gracefully (no recents at next load).
  }
}
