/**
 * The hits of several Mattermost servers as one list, newest first.
 *
 * A server's hits are complete down to its older cursor. Below that it may
 * hold more. So the merged list is only complete down to the newest cursor of
 * all servers, and what lies below is held back until the older pages are in.
 */
import type {
  ChannelHeader,
  SearchHit,
  SearchHitCard,
  SearchResponse,
  ThreadMessage,
} from '../types/api';

export interface AccountHits {
  accountId: string;
  label: string;
  /** Newest first. */
  hits: SearchHit[];
  channels: Record<string, ChannelHeader>;
  /** Null when these are all of the server's hits. */
  olderCursor: string | null;
  /** Other word forms its hits were found on, of all pages held. */
  alsoFound: string[];
}

export interface MergedHit {
  accountId: string;
  accountLabel: string;
  channelId: string;
  /** Null when the answer described no such channel. Its `display_name` is
   *  empty when Mattermost would not name it. */
  channel: ChannelHeader | null;
  message: ThreadMessage;
  card: SearchHitCard | null;
  /** It holds the words as typed, not only another form of them. */
  exact: boolean;
}

export interface MergedHits {
  hits: MergedHit[];
  /** The list is complete down to here, null when it is complete. */
  cutoff: string | null;
  /** Loaded hits older than the cutoff, not in `hits`. */
  heldBack: number;
}

// By instant, never as text: a cursor and a message write the same moment
// differently (`Z` against `+00:00`).
function newestCursor(accounts: readonly AccountHits[]): string | null {
  let newest: string | null = null;
  for (const { olderCursor } of accounts) {
    if (olderCursor === null) continue;
    if (newest === null || Date.parse(olderCursor) > Date.parse(newest)) newest = olderCursor;
  }
  return newest;
}

export function mergeHits(accounts: readonly AccountHits[]): MergedHits {
  const cutoff = newestCursor(accounts);
  const all = accounts.flatMap((account) =>
    account.hits.map((hit) => ({
      at: Date.parse(hit.message.posted_at),
      merged: {
        accountId: account.accountId,
        accountLabel: account.label,
        channelId: hit.channel_id,
        channel: account.channels[hit.channel_id] ?? null,
        message: hit.message,
        card: hit.card,
        exact: hit.exact,
      } satisfies MergedHit,
    })),
  );
  // Same instant: by account, and within one account in the server's order.
  all.sort((a, b) => {
    if (a.at !== b.at) return b.at - a.at;
    if (a.merged.accountId === b.merged.accountId) return 0;
    return a.merged.accountId < b.merged.accountId ? -1 : 1;
  });
  // The hit at the cursor itself is in: the next page is strictly older.
  const from = cutoff === null ? -Infinity : Date.parse(cutoff);
  const hits = all.filter(({ at }) => at >= from).map(({ merged }) => merged);
  return { hits, cutoff, heldBack: all.length - hits.length };
}

/** The hits with the words as typed before the rest, each part in the order it had. */
export function wordsFirst(hits: readonly MergedHit[]): MergedHit[] {
  return [...hits.filter((hit) => hit.exact), ...hits.filter((hit) => !hit.exact)];
}

/** The accounts to ask for an older page: only they keep the cutoff up. */
export function olderTargets(accounts: readonly AccountHits[]): string[] {
  const cutoff = newestCursor(accounts);
  if (cutoff === null) return [];
  return accounts
    .filter((a) => a.olderCursor !== null && Date.parse(a.olderCursor) === Date.parse(cutoff))
    .map((a) => a.accountId);
}

/** An older page behind what is held. */
export function appendOlder<T extends AccountHits>(
  held: T,
  page: Pick<SearchResponse, 'hits' | 'channels' | 'older_cursor' | 'also_found'>,
): T {
  const known = new Set(held.hits.map((hit) => hit.message.post_id));
  const older = page.hits.filter(({ message }) => {
    if (known.has(message.post_id)) return false;
    known.add(message.post_id);
    return true;
  });
  const channels = { ...held.channels };
  for (const [id, header] of Object.entries(page.channels)) {
    // A page whose channel lookup failed carries blank headers.
    if (header.display_name || !channels[id]) channels[id] = header;
  }
  return {
    ...held,
    hits: [...held.hits, ...older],
    channels,
    olderCursor: page.older_cursor,
    alsoFound: [...new Set([...held.alsoFound, ...page.also_found])],
  };
}
