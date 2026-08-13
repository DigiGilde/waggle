/**
 * The channel window around a card, as a list of groups, one per root - the
 * way a Mattermost channel reads: each root is either a plain row or, once it
 * has replies on screen, a group with a rule down its side and a fold row.
 *
 * A group is minimal by default: only its root shows, folded behind a count.
 * The card's own root is the exception - its saved message is always on
 * screen, and the replies it does not need are folded behind one row.
 * Expanding a group (its root id in `expanded`) shows the whole thread once
 * it is fetched.
 *
 * Nesting beats time: a reply written days after its root still sits under
 * that root, not further down the timeline.
 */
import type { ThreadMessage } from '../types/api';

export interface TimelineRow {
  msg: ThreadMessage;
  /** A reply, rendered under its root. */
  indented: boolean;
}

/** One root and whatever of its thread is on screen. */
export interface TimelineGroup {
  /** The root post id: the key for expansion state and for the on-demand fetch. */
  rootId: string;
  rows: TimelineRow[];
  /** Label of the collapse row, verb-led and state-dependent; null when there is nothing to fold. */
  collapse: string | null;
  expanded: boolean;
  /** The card's own thread: fetched up front, and shut, it still shows the saved reply. */
  own: boolean;
}

/** The channel as a list of groups, one per root, in reading order. */
export type NestedTimeline = TimelineGroup[];

export interface NestableThread {
  messages: ThreadMessage[];
  root_post_id: string;
}

export interface NestOptions {
  /** Root ids the reader has opened. */
  expanded?: ReadonlySet<string>;
  /** Threads fetched on demand, by root id. The card's own is passed separately. */
  threads?: ReadonlyMap<string, NestableThread>;
}

const NO_IDS: ReadonlySet<string> = new Set();
const NO_THREADS: ReadonlyMap<string, NestableThread> = new Map();

/** Every row on screen, in reading order. */
export function timelineRows(timeline: NestedTimeline): TimelineRow[] {
  return timeline.flatMap((g) => g.rows);
}

/** Whether the group draws as a thread: a rule down its side and a fold row. */
export function isThreadGroup(group: TimelineGroup): boolean {
  return group.rows.length > 1 || group.collapse !== null;
}

function plain(msg: ThreadMessage): TimelineGroup {
  return {
    rootId: msg.post_id,
    rows: [{ msg, indented: false }],
    collapse: null,
    expanded: false,
    own: false,
  };
}

/** "Toon 12 antwoorden"; "andere" once the saved reply is one of the thread's own. */
function foldedLabel(count: number, others: boolean, expanded: boolean): string {
  const verb = expanded ? 'Verberg' : 'Toon';
  const noun = count === 1 ? 'antwoord' : 'antwoorden';
  if (!others) return `${verb} ${count} ${noun}`;
  return `${verb} ${count} ${count === 1 ? 'ander' : 'andere'} ${noun}`;
}

/**
 * The thread on its own: the root, with its replies indented under it - the
 * same group the channel window nests, minus the channel and with nothing
 * folded away.
 */
export function threadTimeline(thread: NestableThread | null | undefined): NestedTimeline {
  if (!thread) return [];
  const rows = thread.messages.map((msg) => ({
    msg,
    indented: msg.post_id !== thread.root_post_id,
  }));
  if (!rows.length) return [];
  return [{ rootId: thread.root_post_id, rows, collapse: null, expanded: true, own: true }];
}

/** A root other than the card's own, folded on the count the window carries. */
function foreignGroup(
  msg: ThreadMessage,
  expandedIds: ReadonlySet<string>,
  fetched: ReadonlyMap<string, NestableThread>,
): TimelineGroup {
  const count = msg.reply_count;
  if (count < 1) return plain(msg);

  const expanded = expandedIds.has(msg.post_id);
  const loaded = expanded ? fetched.get(msg.post_id) : undefined;
  const replies = loaded ? loaded.messages.filter((m) => m.post_id !== loaded.root_post_id) : [];
  if (loaded && !replies.length) return plain(msg);

  // The thread's own copy of the root: a reaction on it refreshes that query,
  // never the window's.
  const root = loaded?.messages.find((m) => m.post_id === loaded.root_post_id) ?? msg;
  return {
    rootId: msg.post_id,
    rows: [{ msg: root, indented: false }, ...replies.map((m) => ({ msg: m, indented: true }))],
    // The fetched thread outranks the window's count, which is a snapshot.
    collapse: foldedLabel(loaded ? replies.length : count, false, expanded),
    expanded,
    own: false,
  };
}

/**
 * Where the card's own thread goes, and which window rows it swallows.
 *
 * The group takes the root's slot in the window. When the window does not carry
 * the root - a saved reply whose root is older than the first page - it takes
 * the slot of the first thread member the window does carry, which is the saved
 * reply itself, so the group lands where the reader expects to find it.
 */
function ownGroupAt(
  channel: ThreadMessage[],
  thread: NestableThread | null | undefined,
  expandedIds: ReadonlySet<string>,
): { at: number; memberIds: Set<string>; group: TimelineGroup } | null {
  if (!thread) return null;
  const replies = thread.messages.filter((m) => m.post_id !== thread.root_post_id);
  if (!replies.length) return null;

  const memberIds = new Set(thread.messages.map((m) => m.post_id));
  const root =
    thread.messages.find((m) => m.post_id === thread.root_post_id) ??
    channel.find((m) => m.post_id === thread.root_post_id);
  if (!root) return null;

  let at = channel.findIndex((m) => m.post_id === thread.root_post_id);
  if (at < 0) at = channel.findIndex((m) => memberIds.has(m.post_id));
  if (at < 0) return null;

  const expanded = expandedIds.has(thread.root_post_id);
  const savedReply = replies.find((m) => m.is_saved);
  const shown = expanded ? replies : savedReply ? [savedReply] : [];
  const foldable = replies.length - (savedReply ? 1 : 0);
  return {
    at,
    memberIds,
    group: {
      rootId: thread.root_post_id,
      rows: [{ msg: root, indented: false }, ...shown.map((msg) => ({ msg, indented: true }))],
      collapse: foldable ? foldedLabel(foldable, Boolean(savedReply), expanded) : null,
      expanded,
      own: true,
    },
  };
}

/**
 * Merge a time-ordered channel window with the card's own thread and whatever
 * other threads have been fetched on demand.
 *
 * The window is fetched with collapsed threads, so it holds root posts only,
 * plus the saved post itself, which the endpoint appends whether or not it is
 * a reply. Every root with a reply count folds behind a row; the card's own
 * root is the exception, since its thread is already known and its saved
 * reply is always on screen.
 */
export function nestThreadInChannel(
  channel: ThreadMessage[],
  thread: NestableThread | null | undefined,
  options: NestOptions = {},
): NestedTimeline {
  const expandedIds = options.expanded ?? NO_IDS;
  const fetched = options.threads ?? NO_THREADS;

  const own = ownGroupAt(channel, thread, expandedIds);
  const out: NestedTimeline = [];
  channel.forEach((msg, i) => {
    if (own) {
      if (i === own.at) {
        out.push(own.group);
        return;
      }
      if (own.memberIds.has(msg.post_id)) return;
    }
    // The card's own root with a thread that has no replies: its count is a
    // stale snapshot, and its thread is already accounted for.
    if (thread && msg.post_id === thread.root_post_id) {
      out.push(plain(msg));
      return;
    }
    out.push(foreignGroup(msg, expandedIds, fetched));
  });
  return out;
}
