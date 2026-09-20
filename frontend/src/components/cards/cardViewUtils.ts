/**
 * Utility functions co-located with CardView for import convenience.
 * Extracted to a separate module so they can be imported from both
 * .vue and .tsx consumers without re-exporting from the component.
 */

// Mirrors the backend's _INLINE_MIMES (sans images, which we render separately).
// Inline files render in a tab; everything else gets force-downloaded.
const INLINE_FILE_MIMES = new Set(['application/pdf', 'text/plain']);

export function isInlineFileMime(mime: string | null | undefined): boolean {
  return INLINE_FILE_MIMES.has(mime ?? '');
}

// Human filesize formatter (1.2 MB, 430 KB). Returns empty string for null/0.
export function formatFileSize(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${n < 10 && i > 0 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

/**
 * 2-letter initials for an avatar fallback. "John Doe" -> "JD",
 * "Cher" -> "CH", missing/empty -> "?".
 *
 * `words` picks which two words supply the letters: "Noor de Vries" is "NV"
 * under 'ends' and "ND" under 'first-two'.
 */
export function initials(
  name: string | undefined | null,
  words: 'ends' | 'first-two' = 'ends',
): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  const second = words === 'ends' ? parts[parts.length - 1] : parts[1];
  return ((parts[0][0] ?? '') + (second[0] ?? '')).toUpperCase();
}
