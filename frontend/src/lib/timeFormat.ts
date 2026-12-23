/**
 * Human-readable Dutch time formatters used by Focus + Leeslijst rows.
 * Output is intentionally compact ("over 5 min", "3 dagen geleden") so
 * the strings fit on a single row without truncation.
 */

/** Past-tense relative formatter: "zojuist", "5 min geleden", "morgen", etc. */
export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  const diffMin = Math.round((Date.now() - then) / 60000);
  if (diffMin < 1) return 'zojuist';
  if (diffMin < 60) return `${diffMin} min geleden`;
  const hours = Math.round(diffMin / 60);
  if (hours < 24) return `${hours} uur geleden`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} ${days === 1 ? 'dag' : 'dagen'} geleden`;
  const months = Math.round(days / 30);
  return `${months} ${months === 1 ? 'maand' : 'maanden'} geleden`;
}

/** Absolute Dutch date: "19 juni 2026". Empty string for missing or invalid input. */
export function formatDateLong(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Absolute Dutch date and time, to the minute: "5 feb 2025, 17:48". */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('nl-NL', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Future-tense relative formatter: "nu", "over 5 min", "morgen", "over 3 dagen". */
export function formatUntil(iso: string | null | undefined): string {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  const diffMs = then - Date.now();
  if (diffMs <= 0) return 'nu';
  const diffMin = Math.round(diffMs / 60000);
  if (diffMin < 60) return `over ${diffMin} min`;
  const hours = Math.round(diffMin / 60);
  if (hours < 24) return `over ${hours} uur`;
  const days = Math.round(hours / 24);
  if (days === 1) return 'morgen';
  if (days < 30) return `over ${days} dagen`;
  const months = Math.round(days / 30);
  return `over ${months} ${months === 1 ? 'maand' : 'maanden'}`;
}
