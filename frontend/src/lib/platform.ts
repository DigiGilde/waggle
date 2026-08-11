/**
 * Platform facts that decide how we *describe* a keyboard shortcut. The
 * handlers themselves accept both modifiers everywhere (see MessageEditor);
 * this is only about which one we name.
 */

/**
 * iPadOS reports "MacIntel" here, which is what we want: an iPad with a
 * keyboard attached does use Cmd. An iPad without one never gets this far,
 * because `pointerIsCoarse()` suppresses the hint first.
 */
export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || '');
}

/** Cmd on Apple platforms, Ctrl on Windows and Linux. */
export function modifierKey(): '⌘' | 'Ctrl' {
  return isMacPlatform() ? '⌘' : 'Ctrl';
}

/** Option on Apple platforms, Alt on Windows and Linux. */
export function altKey(): '⌥' | 'Alt' {
  return isMacPlatform() ? '⌥' : 'Alt';
}

/**
 * Touch as the primary input, so naming a key combination would be advice the
 * user cannot act on. Same media query nldd-tooltip uses to suppress itself,
 * which keeps the visible tooltip and its aria-describedby in step.
 *
 * Read at call time, not watched: attaching a keyboard to a tablet mid-session
 * does not bring the hint back until a reload.
 */
export function pointerIsCoarse(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(pointer: coarse)').matches;
}

/**
 * A shortcut hint for a tooltip, empty when the device cannot use it. An empty
 * string makes nldd-tooltip suppress both the popover and its description.
 */
export function shortcutHint(key: string): string {
  return pointerIsCoarse() ? '' : `${modifierKey()} + ${key}`;
}
