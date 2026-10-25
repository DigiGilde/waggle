/**
 * Splits the unread rows over the two pages that show them: Postvak and
 * Meelezen. The backend already orders `items` (mentions first, then recency;
 * see `mm_unread.mm_unread`), so this only splits by `priority` and keeps that
 * order within each page.
 *
 * The wire contract is `priority: 'top' | 'feed' | 'hidden'`; on this side of
 * it the buckets are named after the pages that render them.
 *
 * A Meelezen row with an unread mention is shown on BOTH pages rather than
 * moved: being named is worth the Postvak, and the row goes back to being a
 * Meelezen row by itself once the mention is read - no state to keep, no
 * setting overruled for longer than the mention lasts. Mattermost makes the
 * same call for a muted channel, where a mention survives the mute. A hidden
 * row only arrives with a mention, and then shows on the Postvak alone.
 */
import type { PostvakRowData } from '../api/unread';

interface UnreadPages {
  postvak: PostvakRowData[];
  meelezen: PostvakRowData[];
}

export function splitUnreadByPage(rows: PostvakRowData[]): UnreadPages {
  const postvak: PostvakRowData[] = [];
  const meelezen: PostvakRowData[] = [];
  for (const row of rows) {
    if (row.priority === 'top') {
      postvak.push(row);
      continue;
    }
    if (row.priority === 'feed') meelezen.push(row);
    if (row.mention_count > 0) postvak.push(row);
  }
  return { postvak, meelezen };
}
