/**
 * Platform facts that decide how we *describe* a keyboard shortcut. The
 * handlers themselves accept both modifiers everywhere (see MessageEditor);
 * this is only about which one we name.
 */

/**
 * iPadOS reports "MacIntel" here, which is what we want: an iPad with a
 * keyboard attached does use Cmd.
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
 * False on iOS/iPadOS, whose WebKit draws only page 1 of an embedded PDF, and
 * without a PDF viewer. pdfViewerEnabled is true on iOS, so the platform check
 * is needed; iPadOS poses as a Mac.
 */
export function canEmbedPdf(): boolean {
  if (typeof navigator === 'undefined') return true;
  if (navigator.pdfViewerEnabled === false) return false;
  const ios = /iphone|ipad|ipod/i.test(`${navigator.platform || ''} ${navigator.userAgent || ''}`);
  const iPadOs = navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1;
  return !ios && !iPadOs;
}
