/**
 * A card's thread inside the channel window around it, the way a Mattermost
 * channel reads: one timeline of channel posts, with the thread as a single
 * group in the slot its root holds.
 *
 * The group is minimal by default: the saved message is always on screen, and
 * the replies it does not need are folded behind one row. Expanding shows the
 * whole thread in the same place.
 *
 * Nesting beats time: a reply written days after its root still sits under that
 * root, not further down the timeline.
 */
import type { ThreadMessage } from '../types/api';

export interface TimelineRow {
  msg: ThreadMessage;
  /** A reply, rendered under its root. */
  indented: boolean;
}

/** The thread as one block: the rows on screen, plus the row that folds the rest. */
export interface ThreadGroup {
  /** The root first, then the replies being shown. */
  rows: TimelineRow[];
  /** Label of the collapse row, verb-led and state-dependent; null when there is nothing to fold. */
  collapse: string | null;
}

/** The channel around one thread group, which is why it is not a flat list. */
export interface NestedTimeline {
  before: TimelineRow[];
  group: ThreadGroup | null;
  after: TimelineRow[];
}

export interface NestableThread {
  messages: ThreadMessage[];
  root_post_id: string;
}

const EMPTY: NestedTimeline = { before: [], group: null, after: [] };

/** Every row on screen, in reading order. */
export function timelineRows(timeline: NestedTimeline): TimelineRow[] {
  return [...timeline.before, ...(timeline.group?.rows ?? []), ...timeline.after];
}

function flat(channel: ThreadMessage[]): NestedTimeline {
  return { before: channel.map((msg) => ({ msg, indented: false })), group: null, after: [] };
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
  if (!thread) return EMPTY;
  const rows = thread.messages.map((msg) => ({
    msg,
    indented: msg.post_id !== thread.root_post_id,
  }));
  if (rows.length < 2) return { before: rows, group: null, after: [] };
  return { before: [], group: { rows, collapse: null }, after: [] };
}

/**
 * Merge a time-ordered channel window with one thread.
 *
 * The window is fetched with collapsed threads, so it holds root posts only,
 * plus the saved post itself, which the endpoint appends whether or not it is
 * a reply. A thread member therefore never stays in the timeline as a sibling:
 * it is either the root the replies hang off, or one of those replies.
 *
 * The group hangs off its root when the window carries it. When it does not -
 * the root of a saved reply can sit far above the window - the group takes the
 * slot of the saved reply instead, headed by the root, so the conversation
 * still reads from its beginning and the saved message stays findable.
 *
 * Shut, the group shows what it takes to place the saved message: the root, and
 * the saved message itself when that is a reply. `expanded` shows every reply
 * in between. The collapse row covers the same replies either way, so folding
 * back up is always one click.
 *
 * Without a thread, or with one that is a single post, the window is returned
 * unchanged.
 */
export function nestThreadInChannel(
  channel: ThreadMessage[],
  thread: NestableThread | null | undefined,
  expanded = false,
): NestedTimeline {
  if (!thread) return flat(channel);

  const replies = thread.messages.filter((m) => m.post_id !== thread.root_post_id);
  if (!replies.length) return flat(channel);

  const memberIds = new Set(thread.messages.map((m) => m.post_id));
  const root =
    thread.messages.find((m) => m.post_id === thread.root_post_id) ??
    channel.find((m) => m.post_id === thread.root_post_id);
  if (!root) return flat(channel);

  let at = channel.findIndex((m) => m.post_id === thread.root_post_id);
  if (at < 0) at = channel.findIndex((m) => memberIds.has(m.post_id));
  if (at < 0) return flat(channel);

  const savedReply = replies.find((m) => m.is_saved);
  const shown = expanded ? replies : savedReply ? [savedReply] : [];
  const foldable = replies.length - (savedReply ? 1 : 0);

  const group: ThreadGroup = {
    // The thread's own copy of the root: reaction mutations refresh the thread
    // query, never the window's.
    rows: [{ msg: root, indented: false }, ...shown.map((msg) => ({ msg, indented: true }))],
    collapse: foldable ? foldedLabel(foldable, Boolean(savedReply), expanded) : null,
  };

  const before: TimelineRow[] = [];
  const after: TimelineRow[] = [];
  channel.forEach((msg, i) => {
    if (i === at || memberIds.has(msg.post_id)) return;
    (i < at ? before : after).push({ msg, indented: false });
  });
  return { before, group, after };
}
