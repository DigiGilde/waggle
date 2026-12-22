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

let sweeps = 0;

/** How often this page has swept. A draft store that saw one stops writing:
 *  the text is still in its field, and would put the copy back. */
export function personalSweeps(): number {
  return sweeps;
}

export function clearPersonalLocalStorage(): void {
  sweeps += 1;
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

/**
 * A page the browser takes out of its back-forward cache after a sweep still
 * shows and holds what the ended session left in it, so it starts over.
 */
export function reloadWhenRestoredAfterSweep(): void {
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && sweeps > 0) window.location.reload();
  });
}
