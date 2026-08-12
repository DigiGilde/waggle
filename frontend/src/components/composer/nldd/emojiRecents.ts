/**
 * Most-recently-used emoji, persisted to localStorage so the dropdown can put
 * the user's own emoji on top of both the bare `:` trigger and a filtered
 * search.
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
    // Best-effort: a full or blocked localStorage just loses the recents.
  }
}
