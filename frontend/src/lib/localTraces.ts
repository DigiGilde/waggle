/**
 * Personal localStorage traces that must not outlive the session. UI
 * preferences (theme, section collapse) stay; the
 * Clear-Site-Data on logout and account deletion covers browsers that honour
 * it, this sweep covers the rest and the 401 path.
 */
const SWEEP_PREFIXES = [
  'waggle:draft:reply:',
  'waggle:card:',
  'waggle:recent-mentions',
  'waggle:recent-channels',
  'waggle:emoji-recents',
];

export function clearPersonalLocalStorage(): void {
  try {
    const doomed: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && SWEEP_PREFIXES.some((p) => key.startsWith(p))) doomed.push(key);
    }
    for (const key of doomed) window.localStorage.removeItem(key);
  } catch {
    // Private mode / storage disabled: nothing persisted, nothing to sweep.
  }
}
