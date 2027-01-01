/**
 * Every thread in a Postvak row as one block, whichever way it arrived.
 *
 * Two sources, one shape. A thread Mattermost lists as unread - you follow it
 * and it has new replies - comes out of `buildStream` as a group of its own.
 * A channel message whose thread Mattermost does not list gets the footer only:
 * a reply there is unread nowhere, so its replies are context, fetched when the
 * reader opens it.
 *
 * Presentation only, like `buildStream`: nothing here reads or moves a cursor.
 * The one rule that touches reading is that a folded block draws no replies,
 * so an unread reply in it is never seen and its cursor stays where it is.
 */
import type { ThreadMessage } from '../types/api';
import type { StreamGroup, StreamItem } from './unreadStream';

/** At most this many read replies show above the first unread one; more fold
 *  into one "Toon N eerdere antwoorden" line in their place. */
export const EARLIER_SHOWN = 3;

export interface ThreadBlock {
  rootId: string;
  root: StreamItem | null;
  /** Read replies, oldest first. Context: never tracked. */
  earlier: StreamItem[];
  /** From the first unread reply on; empty when nothing in the thread is. */
  fresh: StreamItem[];
  replyCount: number;
  newCount: number;
  lastReplyAt: string | null;
  following: boolean;
  open: boolean;
  pending: boolean;
  failed: boolean;
}

export type Entry =
  | { kind: 'message'; key: string; item: StreamItem }
  | { kind: 'thread'; key: string; block: ThreadBlock };

/** The channel window, as far as the footer blocks need it. */
interface ChannelWindow {
  messages: ThreadMessage[];
  unread_post_ids: readonly string[];
  collapsed_threads?: boolean;
}

/** What the reader did in this visit, per root. */
export interface BlockChoices {
  /** Opened or folded by hand, or pinned by a follow click. */
  toggledOpen: ReadonlyMap<string, boolean>;
  /** The follow state written in this visit, ahead of the window's own. */
  followOverride: ReadonlyMap<string, boolean>;
}

/** The fetched threads of footer blocks, and how their fetches stand. */
export interface FetchedThreads {
  byId: ReadonlyMap<string, { messages: ThreadMessage[] }>;
  pendingIds: ReadonlySet<string>;
  failedIds: ReadonlySet<string>;
}

export function isFollowing(msg: ThreadMessage, choices: BlockChoices): boolean {
  return choices.followOverride.get(msg.post_id) ?? msg.is_following ?? false;
}

/** Channel messages rooting a thread the row does not list. Only under
 *  Collapsed Reply Threads - without it their replies are in the window. */
export function footerRootIds(
  channel: ChannelWindow | undefined,
  listedIds: readonly string[],
): Set<string> {
  if (!channel?.collapsed_threads) return new Set();
  return new Set(
    channel.messages
      .filter((m) => m.reply_count > 0 && !listedIds.includes(m.post_id))
      .map((m) => m.post_id),
  );
}

/**
 * The footer blocks that stand open, which is also what gets fetched. A thread
 * you follow stands open when its own message is new: following is asking to
 * see the replies. Read history the reader paged back into stays folded,
 * however many of its threads they once answered in. A hand toggle wins.
 */
export function openFooterRoots(
  channel: ChannelWindow | undefined,
  footerRoots: ReadonlySet<string>,
  choices: BlockChoices,
): string[] {
  if (!channel) return [];
  return channel.messages
    .filter((m) => footerRoots.has(m.post_id))
    .filter(
      (m) =>
        choices.toggledOpen.get(m.post_id) ??
        (isFollowing(m, choices) && channel.unread_post_ids.includes(m.post_id)),
    )
    .map((m) => m.post_id);
}

function listedBlock(group: StreamGroup, rootId: string, choices: BlockChoices): ThreadBlock {
  const replies = [...group.earlier, ...group.items];
  return {
    rootId,
    root: group.root,
    earlier: group.earlier,
    fresh: group.items,
    replyCount: replies.length,
    newCount: group.items.filter((i) => i.unread).length,
    lastReplyAt: replies.at(-1)?.msg.posted_at ?? null,
    // Listed means followed; only a write in this visit says otherwise.
    following: choices.followOverride.get(rootId) ?? true,
    open: choices.toggledOpen.get(rootId) ?? true,
    pending: false,
    failed: false,
  };
}

/** The later of two ISO times, null when neither is there. */
function laterOf(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a || !b) return a || b || null;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

function footerBlock(
  item: StreamItem,
  open: boolean,
  choices: BlockChoices,
  fetched: FetchedThreads,
): ThreadBlock {
  const rootId = item.msg.post_id;
  const thread = fetched.byId.get(rootId);
  const earlier: StreamItem[] = (thread?.messages ?? [])
    .filter((m) => m.post_id !== rootId)
    .map((msg) => ({ msg, unread: false, tracked: false }));
  // A retry counts as pending too: the query keeps its error while it refetches.
  const pending = fetched.pendingIds.has(rootId);
  return {
    rootId,
    root: item,
    earlier,
    fresh: [],
    // Whichever is ahead: the fetch for a thread just answered in, the
    // message's own count for a folded thread that has not been fetched since.
    replyCount: Math.max(earlier.length, item.msg.reply_count),
    newCount: 0,
    lastReplyAt: laterOf(item.msg.last_reply_at, earlier.at(-1)?.msg.posted_at),
    following: isFollowing(item.msg, choices),
    open,
    pending,
    failed: !pending && fetched.failedIds.has(rootId),
  };
}

/** The stream, flattened: channel messages, and every thread as one block. */
export function buildEntries(
  stream: StreamGroup[],
  footerRoots: ReadonlySet<string>,
  openRoots: readonly string[],
  choices: BlockChoices,
  fetched: FetchedThreads,
): Entry[] {
  return stream.flatMap((group): Entry[] => {
    if (group.threadId) {
      const block = listedBlock(group, group.threadId, choices);
      return [{ kind: 'thread', key: `thread-${block.rootId}`, block }];
    }
    return group.items.map((item): Entry => {
      const rootId = item.msg.post_id;
      if (!footerRoots.has(rootId)) return { kind: 'message', key: rootId, item };
      const block = footerBlock(item, openRoots.includes(rootId), choices, fetched);
      return { kind: 'thread', key: `thread-${rootId}`, block };
    });
  });
}

/** The read replies a block shows: all of them once revealed, the last few
 *  before that. */
export function shownEarlier(block: ThreadBlock, revealed: boolean): StreamItem[] {
  return revealed ? block.earlier : block.earlier.slice(-EARLIER_SHOWN);
}

export function hiddenEarlier(block: ThreadBlock, revealed: boolean): number {
  return block.earlier.length - shownEarlier(block, revealed).length;
}

/** The replies a block draws, oldest first; none while it is folded. */
export function shownReplies(block: ThreadBlock, revealed: boolean): StreamItem[] {
  return block.open ? [...shownEarlier(block, revealed), ...block.fresh] : [];
}

/** Everything a block draws, its own message first. */
export function blockItems(block: ThreadBlock, revealed: boolean): StreamItem[] {
  return [...(block.root ? [block.root] : []), ...shownReplies(block, revealed)];
}

/** Where "Nieuw" goes: above the first unread reply. */
export function firstNew(block: ThreadBlock): StreamItem | undefined {
  return block.fresh.find((i) => i.unread);
}
