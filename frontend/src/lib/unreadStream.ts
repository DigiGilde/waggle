/**
 * One channel row, one chronological stream - and one button, several cursors.
 *
 * Mattermost keeps a channel and the threads inside it in separate ledgers,
 * each with its own read cursor. The reader sees one conversation, so the two
 * are woven together here, at the presentation boundary; the cursors stay
 * apart, because they really are apart.
 *
 * The two primitives have opposite semantics, and both are load-bearing:
 * `set_post_unread` makes the post it names the FIRST UNREAD one, so a channel
 * write names the oldest post the user never saw. `mark_thread_read` assigns
 * `LastViewed` inclusively, so a thread write names the newest reply the user
 * did see. They must not be made consistent.
 *
 * Two functions, and only one of them touches read state: `buildStream` is
 * presentation and knows nothing about cursors, `planCursors` is where every
 * cursor write is decided, per ledger and bounded by what was in the viewport.
 */
import type { ThreadMessage } from '../types/api';

/** One source of messages with one read cursor behind it. */
export interface StreamSource {
  /** null for the channel itself, the thread's root post id otherwise. */
  threadId: string | null;
  /** The thread's own message, drawn above its replies. Never one of `messages`. */
  root: ThreadMessage | null;
  /** Oldest first. For a thread source: its replies, without the root. */
  messages: ThreadMessage[];
  /** Which of `messages` are unread in this source's own ledger. */
  unreadIds: readonly string[];
}

export interface StreamItem {
  msg: ThreadMessage;
  unread: boolean;
  /** Seen-tracked and a navigation stop. Context is not: drawing it may never
   *  move a cursor. */
  tracked: boolean;
}

/** One block of the stream: a run of channel messages, or a whole thread. */
export interface StreamGroup {
  key: string;
  threadId: string | null;
  /** The thread's own message, drawn above its replies. Context, unless it is
   *  an unread channel message: then the block stands in for it and tracks it. */
  root: StreamItem | null;
  /** Replies between the root and the first unread one. Context the reader
   *  asks for: never tracked, so they cannot move a cursor. */
  earlier: StreamItem[];
  items: StreamItem[];
}

interface Entry {
  at: number;
  /** post_id of the entry's anchor, for the tie-break. */
  sortId: string;
  group: StreamGroup;
}

/**
 * The channel's messages in time order, with each thread woven in as one block.
 *
 * A thread appears exactly once, at the time of its oldest unread reply: the
 * reader meets it where it became news, and reads it whole instead of meeting
 * the same subject three times over. Everything else keeps its own timestamp,
 * so the channel itself still reads chronologically.
 *
 * A root that is itself unread in the channel is where the thread became news:
 * the block moves up to it and the root leaves the channel run, so a new
 * message with replies is not drawn twice. A read root stays context only.
 *
 * The replies before that first unread one are the block's `earlier`, not its
 * items - already-read history that the block offers rather than shows.
 */
export function buildStream(sources: StreamSource[]): StreamGroup[] {
  const entries: Entry[] = [];
  const channel = sources.find((s) => s.threadId === null);
  const channelUnread = new Set(channel?.unreadIds);
  const absorbed = new Set<string>();

  for (const source of sources) {
    if (source.threadId === null) continue;
    const unread = new Set(source.unreadIds);
    // A thread the row carries but nothing is unread in reads whole, from its
    // oldest reply: there is no unread one to anchor it to.
    const found = source.messages.findIndex((m) => unread.has(m.post_id));
    const from = found < 0 ? 0 : found;
    const anchor = source.messages[from];
    if (!anchor) continue;
    const newRoot = source.root && channelUnread.has(source.root.post_id) ? source.root : null;
    if (newRoot) absorbed.add(newRoot.post_id);
    const at = newRoot ?? anchor;
    entries.push({
      at: Date.parse(at.posted_at),
      sortId: at.post_id,
      group: {
        key: `${source.threadId}-${anchor.post_id}`,
        threadId: source.threadId,
        root: source.root && { msg: source.root, unread: !!newRoot, tracked: !!newRoot },
        earlier: source.messages
          .slice(0, from)
          .map((msg) => ({ msg, unread: false, tracked: false })),
        items: source.messages
          .slice(from)
          .map((msg) => ({ msg, unread: unread.has(msg.post_id), tracked: true })),
      },
    });
  }

  for (const msg of channel?.messages ?? []) {
    if (absorbed.has(msg.post_id)) continue;
    entries.push({
      at: Date.parse(msg.posted_at),
      sortId: msg.post_id,
      group: {
        key: `channel-${msg.post_id}`,
        threadId: null,
        root: null,
        earlier: [],
        items: [{ msg, unread: channelUnread.has(msg.post_id), tracked: true }],
      },
    });
  }

  // post_id as the tie-break: Mattermost timestamps are whole milliseconds and
  // two messages can share one, which would otherwise reorder between renders.
  entries.sort((a, b) => a.at - b.at || (a.sortId < b.sortId ? -1 : 1));

  const groups: StreamGroup[] = [];
  for (const entry of entries) {
    const last = groups.at(-1);
    if (last && last.threadId === null && entry.group.threadId === null) {
      last.items.push(...entry.group.items);
      continue;
    }
    groups.push(entry.group);
  }
  return groups;
}

interface ThreadCursorWrite {
  threadId: string;
  /** ms epoch of the newest reply the user saw in this thread. */
  timestampMs: number;
}

interface CursorPlan {
  /** The oldest channel post never seen: what `set_post_unread` is given. */
  channelPostId: string | null;
  /** Every loaded channel post was seen, which no post id can express. */
  channelAllSeen: boolean;
  /** The newest channel post that was seen. Bounds the write when the loaded
   *  window may not reach the end of the channel, so `channelAllSeen` says
   *  nothing about the messages behind it. */
  channelNewestSeenId: string | null;
  threads: ThreadCursorWrite[];
  /** Unread messages, in any ledger, that were never in the viewport. */
  unseenCount: number;
  hasSeen: boolean;
}

function lastSeenIndex(messages: ThreadMessage[], seen: ReadonlySet<string>): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (seen.has(messages[i]!.post_id)) return i;
  }
  return -1;
}

/**
 * What each cursor may be moved to, given what was actually in the viewport.
 *
 * Each source is bounded by its own last seen message. Bounding the channel by
 * a seen thread reply - or the other way round - would mark a message read
 * that nobody looked at, silently and on every Mattermost client.
 */
export function planCursors(sources: StreamSource[], seen: ReadonlySet<string>): CursorPlan {
  const plan: CursorPlan = {
    channelPostId: null,
    channelAllSeen: false,
    channelNewestSeenId: null,
    threads: [],
    unseenCount: 0,
    hasSeen: false,
  };

  for (const source of sources) {
    const at = lastSeenIndex(source.messages, seen);
    const unread = new Set(source.unreadIds);
    plan.unseenCount += source.messages
      .slice(at + 1)
      .filter((m) => unread.has(m.post_id)).length;
    if (at < 0) continue;

    if (source.threadId === null) {
      // Read history above the first unread post is context the reader asked
      // for: naming a post up there would drag the cursor back.
      const firstUnread = source.messages.findIndex((m) => unread.has(m.post_id));
      if (firstUnread < 0 || at < firstUnread) continue;
      plan.hasSeen = true;
      plan.channelPostId = source.messages[at + 1]?.post_id ?? null;
      plan.channelAllSeen = at === source.messages.length - 1;
      plan.channelNewestSeenId = source.messages[at]!.post_id;
      continue;
    }
    plan.hasSeen = true;
    plan.threads.push({
      threadId: source.threadId,
      timestampMs: Date.parse(source.messages[at]!.posted_at),
    });
  }
  return plan;
}
