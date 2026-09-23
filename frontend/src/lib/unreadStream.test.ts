import { describe, expect, it } from 'vitest';

import type { ThreadMessage } from '../types/api';
import { buildStream, planCursors, type StreamGroup, type StreamSource } from './unreadStream';

const T0 = Date.parse('2026-08-18T10:00:00Z');

function msg(id: string, minute: number, extra: Partial<ThreadMessage> = {}): ThreadMessage {
  return {
    post_id: id,
    message: `bericht ${id}`,
    author_id: `u-${id}`,
    author_username: 'sam',
    author_display_name: 'Sam Jansen',
    author_avatar_version: 0,
    posted_at: new Date(T0 + minute * 60_000).toISOString(),
    is_root: false,
    is_saved: false,
    attachments: [],
    reactions: [],
    reply_count: 0,
    ...extra,
  };
}

/** c1 c2 a1 b1 a2 b2 c3 c4 - two threads interleaved inside one channel. */
function interleaved(): StreamSource[] {
  return [
    {
      threadId: null,
      root: null,
      messages: [msg('c1', 1), msg('c2', 2), msg('c3', 7), msg('c4', 8)],
      unreadIds: ['c2', 'c3', 'c4'],
    },
    {
      threadId: 'ta',
      root: msg('ta', 0, { is_root: true }),
      messages: [msg('a1', 3), msg('a2', 5)],
      unreadIds: ['a1', 'a2'],
    },
    {
      threadId: 'tb',
      root: msg('tb', 0, { is_root: true }),
      messages: [msg('b1', 4), msg('b2', 6)],
      unreadIds: ['b1', 'b2'],
    },
  ];
}

/** The post ids the stream shows, oldest first. A thread's root and its
 *  `earlier` replies are drawn but are not items, so they never appear here. */
function itemIds(groups: StreamGroup[]): string[] {
  return groups.flatMap((g) => g.items.map((i) => i.msg.post_id));
}

describe('buildStream', () => {
  it('weaves channel messages and thread replies into one chronological stream', () => {
    expect(itemIds(buildStream(interleaved()))).toEqual([
      'c1',
      'c2',
      'a1',
      'a2',
      'b1',
      'b2',
      'c3',
      'c4',
    ]);
  });

  // The point of the block: a thread is read once, whole, where it became news.
  // Its replies straddle another thread's and the channel's own messages, and
  // it still appears exactly once - at its oldest unread reply.
  it('gives a thread one block, at the time of its oldest unread reply', () => {
    const groups = buildStream(interleaved());

    expect(groups.map((g) => [g.threadId, g.items.map((i) => i.msg.post_id)])).toEqual([
      [null, ['c1', 'c2']],
      ['ta', ['a1', 'a2']],
      ['tb', ['b1', 'b2']],
      [null, ['c3', 'c4']],
    ]);
  });

  it('places the block by its oldest unread reply, not by its root or its last', () => {
    const sources: StreamSource[] = [
      {
        threadId: null,
        root: null,
        messages: [msg('c1', 1), msg('c2', 4), msg('c3', 9)],
        unreadIds: ['c2', 'c3'],
      },
      {
        threadId: 'ta',
        // The root is older than every channel message, the last reply newer.
        root: msg('ta', 0, { is_root: true }),
        messages: [msg('a1', 2), msg('a2', 6), msg('a3', 8)],
        unreadIds: ['a2', 'a3'],
      },
    ];

    const groups = buildStream(sources);
    expect(groups.map((g) => [g.threadId, g.items.map((i) => i.msg.post_id)])).toEqual([
      [null, ['c1', 'c2']],
      ['ta', ['a2', 'a3']],
      [null, ['c3']],
    ]);
  });

  // Read replies before the first unread one are context the block offers, not
  // messages it shows - and they are never tracked, so drawing them can never
  // move a cursor.
  it('keeps the replies before the first unread one out of the stream items', () => {
    const sources: StreamSource[] = [
      { threadId: null, root: null, messages: [msg('c1', 1)], unreadIds: [] },
      {
        threadId: 'ta',
        root: msg('ta', 0, { is_root: true }),
        messages: [msg('a1', 2), msg('a2', 3), msg('a3', 4)],
        unreadIds: ['a3'],
      },
    ];

    const groups = buildStream(sources);
    expect(groups[1]!.earlier.map((i) => i.msg.post_id)).toEqual(['a1', 'a2']);
    expect(groups[1]!.items.map((i) => i.msg.post_id)).toEqual(['a3']);
    expect(itemIds(groups)).toEqual(['c1', 'a3']);
    expect(itemIds(groups)).not.toContain('ta');
    expect(groups[1]!.root?.tracked).toBe(false);
    expect(groups[1]!.earlier.every((i) => !i.tracked)).toBe(true);
  });

  it('reads a thread with nothing unread whole, from its oldest reply', () => {
    const sources: StreamSource[] = [
      {
        threadId: 'ta',
        root: msg('ta', 0, { is_root: true }),
        messages: [msg('a1', 2), msg('a2', 3)],
        unreadIds: [],
      },
    ];

    const groups = buildStream(sources);
    expect(groups[0]!.earlier).toEqual([]);
    expect(groups[0]!.items.map((i) => i.msg.post_id)).toEqual(['a1', 'a2']);
  });

  it('carries the root once per block, above the replies it belongs to', () => {
    const sources: StreamSource[] = [
      { threadId: null, root: null, messages: [msg('c1', 1)], unreadIds: [] },
      {
        threadId: 'ta',
        root: msg('ta', 0, { is_root: true }),
        messages: [msg('a1', 2), msg('a2', 3), msg('a3', 4)],
        unreadIds: ['a1', 'a2', 'a3'],
      },
    ];

    const groups = buildStream(sources);
    expect(groups).toHaveLength(2);
    expect(groups[1]!.root?.msg.post_id).toBe('ta');
    expect(groups[1]!.items.map((i) => i.msg.post_id)).toEqual(['a1', 'a2', 'a3']);
    // A channel group needs no header: it is the channel itself.
    expect(groups[0]!.root).toBeNull();
  });

  it('marks unread messages rather than cutting the context away', () => {
    const groups = buildStream(interleaved());
    const flat = groups.flatMap((g) => g.items);

    expect(flat.filter((i) => i.unread).map((i) => i.msg.post_id)).toEqual([
      'c2',
      'a1',
      'a2',
      'b1',
      'b2',
      'c3',
      'c4',
    ]);
    // c1 is read context and stays on screen.
    expect(flat.find((i) => i.msg.post_id === 'c1')!.unread).toBe(false);
  });

  /** c1, then a new root with replies, with c2 posted before its first reply. */
  function newThread(rootUnread: boolean): StreamSource[] {
    return [
      {
        threadId: null,
        root: null,
        messages: [msg('c1', 1), msg('ta', 2), msg('c2', 3)],
        unreadIds: rootUnread ? ['ta', 'c2'] : ['c2'],
      },
      {
        threadId: 'ta',
        root: msg('ta', 2, { is_root: true }),
        messages: [msg('a1', 4), msg('a2', 5)],
        unreadIds: ['a1', 'a2'],
      },
    ];
  }

  it('moves a thread up to its root when the root is new in the channel', () => {
    const groups = buildStream(newThread(true));

    expect(groups.map((g) => [g.threadId, g.items.map((i) => i.msg.post_id)])).toEqual([
      [null, ['c1']],
      ['ta', ['a1', 'a2']],
      [null, ['c2']],
    ]);
    expect(groups[1]!.root?.msg.post_id).toBe('ta');
    expect(groups[1]!.root?.tracked).toBe(true);
    expect(groups[1]!.root?.unread).toBe(true);
  });

  // Read history loaded on request: the root stays where it was, and the block
  // stays with the news instead of sinking into what was already read.
  it('leaves a read root in the channel and the block at its first unread reply', () => {
    const groups = buildStream(newThread(false));

    expect(groups.map((g) => [g.threadId, g.items.map((i) => i.msg.post_id)])).toEqual([
      [null, ['c1', 'ta', 'c2']],
      ['ta', ['a1', 'a2']],
    ]);
    expect(groups[1]!.root?.tracked).toBe(false);
  });

  it('keeps a stable order when two messages share a timestamp', () => {
    const sources: StreamSource[] = [
      { threadId: null, root: null, messages: [msg('cb', 1), msg('ca', 1)], unreadIds: [] },
      {
        threadId: 't',
        root: msg('t', 0, { is_root: true }),
        messages: [msg('aa', 1)],
        unreadIds: [],
      },
    ];

    expect(itemIds(buildStream(sources))).toEqual(['aa', 'ca', 'cb']);
  });
});

describe('planCursors', () => {
  // The reason this module exists. One button, several ledgers: the channel
  // cursor and every thread cursor must each be bounded by the last item the
  // user saw *in that ledger*. Bound one by another and a reply leaves the
  // Postvak without ever being marked read in Mattermost.
  it('bounds every cursor by its own last seen item, and no further', () => {
    // Seen: c1, c2 in the channel, a1 in thread A, b1 and b2 in thread B.
    // Never seen: c3, c4 and a2.
    const seen = new Set(['c1', 'c2', 'a1', 'b1', 'b2']);

    const plan = planCursors(interleaved(), seen);

    // set_post_unread makes the post it names the FIRST UNREAD one, so the
    // channel sends the oldest post it never saw - c3, not c4 and not b2.
    expect(plan.channelPostId).toBe('c3');
    expect(plan.channelAllSeen).toBe(false);
    // mark_thread_read sets LastViewed inclusively, so a thread sends the
    // NEWEST reply it saw. Thread A stops at a1 although b2 is later in the
    // stream; thread B reaches b2.
    expect(plan.threads).toEqual([
      { threadId: 'ta', timestampMs: T0 + 3 * 60_000 },
      { threadId: 'tb', timestampMs: T0 + 6 * 60_000 },
    ]);
    // c3, c4 and a2 stay unread, and the button says so.
    expect(plan.unseenCount).toBe(3);
    expect(plan.hasSeen).toBe(true);
  });

  it('leaves a thread alone when none of its replies was seen', () => {
    const plan = planCursors(interleaved(), new Set(['c1', 'c2']));

    expect(plan.channelPostId).toBe('c3');
    expect(plan.threads).toEqual([]);
    expect(plan.unseenCount).toBe(6);
  });

  it('moves a thread cursor without touching the channel one', () => {
    const plan = planCursors(interleaved(), new Set(['a1', 'a2']));

    expect(plan.channelPostId).toBeNull();
    expect(plan.channelAllSeen).toBe(false);
    expect(plan.threads).toEqual([{ threadId: 'ta', timestampMs: T0 + 5 * 60_000 }]);
    expect(plan.hasSeen).toBe(true);
  });

  it('reports that the channel is fully seen, which no post id can express', () => {
    const plan = planCursors(interleaved(), new Set(['c1', 'c2', 'c3', 'c4']));

    expect(plan.channelPostId).toBeNull();
    expect(plan.channelAllSeen).toBe(true);
  });

  // The window can end before the channel does, and then "all seen" only means
  // "all of what we loaded". The newest seen post is what can still bound a
  // write in that case.
  it('names the newest channel post that was seen', () => {
    expect(planCursors(interleaved(), new Set(['c1', 'c2', 'a1'])).channelNewestSeenId).toBe('c2');
    expect(planCursors(interleaved(), new Set(['c1', 'c2', 'c3', 'c4'])).channelNewestSeenId).toBe(
      'c4',
    );
    expect(planCursors(interleaved(), new Set(['a1'])).channelNewestSeenId).toBeNull();
  });

  // "Toon eerdere berichten" puts read history above the first unread post. A
  // write naming a post up there would make read messages unread again.
  it('leaves the channel cursor alone when only read history was seen', () => {
    const sources: StreamSource[] = [
      {
        threadId: null,
        root: null,
        messages: [msg('h1', 1), msg('h2', 2), msg('h3', 3), msg('c1', 4), msg('c2', 5)],
        unreadIds: ['c1', 'c2'],
      },
    ];

    const plan = planCursors(sources, new Set(['h1', 'h2']));

    expect(plan.hasSeen).toBe(false);
    expect(plan.channelPostId).toBeNull();
    expect(plan.channelAllSeen).toBe(false);
    expect(plan.unseenCount).toBe(2);
    // Once an unread post was seen, history above it changes nothing.
    expect(planCursors(sources, new Set(['h1', 'c1'])).channelPostId).toBe('c2');
    expect(planCursors(sources, new Set(['c1'])).channelPostId).toBe('c2');
  });

  it('has nothing to write when nothing was seen', () => {
    const plan = planCursors(interleaved(), new Set());

    expect(plan.hasSeen).toBe(false);
    expect(plan.channelPostId).toBeNull();
    expect(plan.channelAllSeen).toBe(false);
    expect(plan.threads).toEqual([]);
  });

  // A read message the user scrolled past is not what bounds the write; the
  // unread ones behind the last seen item are what stays behind.
  // The block draws a new root, but the root is still a channel message: seeing
  // it moves the channel cursor, never the thread one.
  it('bounds the channel cursor by a new thread root that was seen', () => {
    const sources: StreamSource[] = [
      {
        threadId: null,
        root: null,
        messages: [msg('c1', 1), msg('ta', 2), msg('c2', 3)],
        unreadIds: ['ta', 'c2'],
      },
      {
        threadId: 'ta',
        root: msg('ta', 2, { is_root: true }),
        messages: [msg('a1', 4)],
        unreadIds: ['a1'],
      },
    ];

    const plan = planCursors(sources, new Set(['ta']));
    expect(plan.channelPostId).toBe('c2');
    expect(plan.threads).toEqual([]);
  });

  it('counts only unread messages as left behind', () => {
    const sources: StreamSource[] = [
      {
        threadId: null,
        root: null,
        messages: [msg('c1', 1), msg('c2', 2), msg('c3', 3)],
        unreadIds: ['c3'],
      },
    ];

    expect(planCursors(sources, new Set(['c1'])).unseenCount).toBe(1);
    expect(planCursors(sources, new Set(['c1', 'c2', 'c3'])).unseenCount).toBe(0);
  });
});
