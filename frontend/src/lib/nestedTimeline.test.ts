import { describe, expect, it } from 'vitest';

import {
  isThreadGroup,
  nestThreadInChannel,
  threadTimeline,
  timelineRows,
  type NestableThread,
  type NestedTimeline,
  type TimelineGroup,
} from './nestedTimeline';
import type { ThreadMessage } from '../types/api';

function msg(post_id: string, over: Partial<ThreadMessage> = {}): ThreadMessage {
  return {
    post_id,
    author_id: 'u-1',
    author_username: 'noor',
    author_display_name: 'Noor Visser',
    message: post_id,
    posted_at: '2026-07-14T08:00:00+00:00',
    is_root: false,
    is_saved: false,
    reply_count: 0,
    attachments: [],
    reactions: [],
    ...over,
  };
}

/** `id` per row, a `>` in front of the indented ones, the collapse row in `[]`. */
function shape(timeline: NestedTimeline): string[] {
  return timeline.flatMap((g) =>
    isThreadGroup(g)
      ? [
          ...g.rows.map((r) => (r.indented ? `> ${r.msg.post_id}` : r.msg.post_id)),
          ...(g.collapse ? [`[${g.collapse}]`] : []),
        ]
      : g.rows.map((r) => r.msg.post_id),
  );
}

function groupFor(timeline: NestedTimeline, rootId: string): TimelineGroup | undefined {
  return timeline.find((g) => g.rootId === rootId);
}

function ownGroup(timeline: NestedTimeline): TimelineGroup | undefined {
  return timeline.find((g) => g.own);
}

const channel = [msg('c1'), msg('c2'), msg('c3'), msg('c4')];

function thread(over: Partial<NestableThread> = {}): NestableThread {
  return {
    root_post_id: 'c2',
    messages: [msg('c2', { is_root: true }), msg('r1'), msg('r2')],
    ...over,
  };
}

/** A thread of `n` replies under c2, with `saved` (1-based) the saved reply. */
function replies(n: number, saved = 0): NestableThread {
  return thread({
    messages: [
      msg('c2', { is_root: true }),
      ...Array.from({ length: n }, (_, i) => msg(`r${i + 1}`, { is_saved: i + 1 === saved })),
    ],
  });
}

describe('nestThreadInChannel', () => {
  it('leaves the window alone when there is no thread', () => {
    expect(shape(nestThreadInChannel(channel, null))).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(shape(nestThreadInChannel(channel, undefined))).toEqual(['c1', 'c2', 'c3', 'c4']);
  });

  it('leaves the window alone when the thread is a single post', () => {
    const alone = thread({ messages: [msg('c2', { is_root: true })] });
    expect(shape(nestThreadInChannel(channel, alone))).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(ownGroup(nestThreadInChannel(channel, alone))).toBeUndefined();
  });

  // The window's job is the channel: the thread is placed, not unfolded.
  it('folds the replies of a saved root behind one row', () => {
    expect(shape(nestThreadInChannel(channel, thread()))).toEqual([
      'c1',
      'c2',
      '[Toon 2 antwoorden]',
      'c3',
      'c4',
    ]);
  });

  it('nests the replies directly under their root once expanded, in thread order', () => {
    expect(shape(nestThreadInChannel(channel, thread(), { expanded: new Set(['c2']) }))).toEqual([
      'c1',
      'c2',
      '> r1',
      '> r2',
      '[Verberg 2 antwoorden]',
      'c3',
      'c4',
    ]);
  });

  // Same replies either way: the row that folded them has to fold them back,
  // so only the verb turns over.
  it('turns the collapse row over to "Verberg" once the thread is open', () => {
    const shut = nestThreadInChannel(channel, thread());
    const open = nestThreadInChannel(channel, thread(), { expanded: new Set(['c2']) });
    expect(ownGroup(shut)?.collapse).toBe('Toon 2 antwoorden');
    expect(ownGroup(open)?.collapse).toBe('Verberg 2 antwoorden');
  });

  it('counts one reply in the singular', () => {
    const one = thread({ messages: [msg('c2', { is_root: true }), msg('r1')] });
    expect(ownGroup(nestThreadInChannel(channel, one))?.collapse).toBe('Toon 1 antwoord');
  });

  // The saved message is the exception: it is on screen before anything is
  // expanded, so the count is of the replies beside it.
  it('shows a saved reply under its root and counts the rest as "andere"', () => {
    const t = replies(12, 4);
    expect(shape(nestThreadInChannel(channel, t))).toEqual([
      'c1',
      'c2',
      '> r4',
      '[Toon 11 andere antwoorden]',
      'c3',
      'c4',
    ]);
  });

  it('counts one other reply in the singular', () => {
    expect(ownGroup(nestThreadInChannel(channel, replies(2, 1)))?.collapse).toBe(
      'Toon 1 ander antwoord',
    );
  });

  it('expands a saved reply into the whole thread, in thread order', () => {
    expect(
      shape(nestThreadInChannel(channel, replies(3, 2), { expanded: new Set(['c2']) })),
    ).toEqual([
      'c1',
      'c2',
      '> r1',
      '> r2',
      '> r3',
      '[Verberg 2 andere antwoorden]',
      'c3',
      'c4',
    ]);
  });

  // Nothing is hidden, so there is nothing to offer: root plus the saved reply
  // is already the whole thread.
  it('offers no collapse row when the saved reply is the only reply', () => {
    const t = replies(1, 1);
    expect(shape(nestThreadInChannel(channel, t))).toEqual(['c1', 'c2', '> r1', 'c3', 'c4']);
    expect(ownGroup(nestThreadInChannel(channel, t))?.collapse).toBeNull();
    expect(shape(nestThreadInChannel(channel, t, { expanded: new Set(['c2']) }))).toEqual(
      shape(nestThreadInChannel(channel, t)),
    );
  });

  // The rule the whole merge exists for: a reply belongs to its root, not to
  // the moment it was written.
  it('keeps a reply under its root even when later channel posts came first', () => {
    const late = thread({
      messages: [
        msg('c2', { is_root: true, posted_at: '2026-07-14T08:00:00+00:00' }),
        msg('r1', { posted_at: '2026-07-17T09:00:00+00:00' }),
      ],
    });
    const window = [
      msg('c1', { posted_at: '2026-07-14T07:00:00+00:00' }),
      msg('c2', { posted_at: '2026-07-14T08:00:00+00:00' }),
      msg('c3', { posted_at: '2026-07-15T08:00:00+00:00' }),
    ];
    expect(shape(nestThreadInChannel(window, late, { expanded: new Set(['c2']) }))).toEqual([
      'c1',
      'c2',
      '> r1',
      '[Verberg 1 antwoord]',
      'c3',
    ]);
  });

  // The context endpoint appends the saved post to the window whatever it is,
  // so a saved reply arrives from both sources.
  it('renders a saved reply once, nested, not twice', () => {
    const window = [msg('c1'), msg('c2'), msg('r2', { is_saved: true }), msg('c3')];
    const t = thread({
      messages: [msg('c2', { is_root: true }), msg('r1'), msg('r2', { is_saved: true })],
    });
    const rows = timelineRows(nestThreadInChannel(window, t));
    expect(shape(nestThreadInChannel(window, t))).toEqual([
      'c1',
      'c2',
      '> r2',
      '[Toon 1 ander antwoord]',
      'c3',
    ]);
    expect(rows.filter((r) => r.msg.is_saved)).toHaveLength(1);
  });

  it('heads the group with the root when the window has no room for it yet', () => {
    const window = [msg('c5'), msg('r2', { is_saved: true }), msg('c6')];
    const t = thread({
      messages: [msg('c2', { is_root: true }), msg('r1'), msg('r2', { is_saved: true })],
    });
    expect(shape(nestThreadInChannel(window, t))).toEqual([
      'c5',
      'c2',
      '> r2',
      '[Toon 1 ander antwoord]',
      'c6',
    ]);
    expect(timelineRows(nestThreadInChannel(window, t)).filter((r) => r.msg.is_saved)).toHaveLength(1);
  });

  it('drops the anchor slot once paging back brings the real root in', () => {
    const window = [msg('c1'), msg('c2'), msg('c3'), msg('r2', { is_saved: true }), msg('c4')];
    const t = thread({
      messages: [msg('c2', { is_root: true }), msg('r1'), msg('r2', { is_saved: true })],
    });
    expect(shape(nestThreadInChannel(window, t))).toEqual([
      'c1',
      'c2',
      '> r2',
      '[Toon 1 ander antwoord]',
      'c3',
      'c4',
    ]);
  });

  it('keeps the channel order across groups, thread group included', () => {
    const t = nestThreadInChannel(channel, thread());
    expect(t.map((g) => g.rootId)).toEqual(['c1', 'c2', 'c3', 'c4']);
  });

  it('leaves the window alone when it carries no part of the thread', () => {
    const t = thread({ root_post_id: 'x1', messages: [msg('x1', { is_root: true }), msg('x2')] });
    expect(shape(nestThreadInChannel(channel, t))).toEqual(['c1', 'c2', 'c3', 'c4']);
  });

  it('has nothing to nest into an empty window', () => {
    expect(shape(nestThreadInChannel([], thread()))).toEqual([]);
  });

  // Reaction mutations invalidate the thread query and never the window's, so
  // the thread's copy of the root is the fresher of the two.
  it('takes the root row from the thread, not from the window', () => {
    const window = [msg('c1'), msg('c2', { message: 'oud' })];
    const t = thread({
      messages: [msg('c2', { is_root: true, message: 'vers' }), msg('r1')],
    });
    const group = ownGroup(nestThreadInChannel(window, t));
    expect(group?.rows[0].msg.message).toBe('vers');
    expect(group?.rows[0].msg.is_root).toBe(true);
  });

  it('falls back to the window copy when the thread omits its own root', () => {
    const t = thread({ messages: [msg('r1'), msg('r2')] });
    const timeline = nestThreadInChannel(channel, t, { expanded: new Set(['c2']) });
    expect(shape(timeline)).toEqual(['c1', 'c2', '> r1', '> r2', '[Verberg 2 antwoorden]', 'c3', 'c4']);
    expect(ownGroup(timeline)?.rows[0].msg.is_root).toBe(false);
  });

  it('nests a thread that starts at the head of the window', () => {
    const t = thread({ root_post_id: 'c1', messages: [msg('c1', { is_root: true }), msg('r1')] });
    expect(shape(nestThreadInChannel(channel, t, { expanded: new Set(['c1']) }))).toEqual([
      'c1',
      '> r1',
      '[Verberg 1 antwoord]',
      'c2',
      'c3',
      'c4',
    ]);
  });

  it('nests a thread that ends the window', () => {
    const t = thread({ root_post_id: 'c4', messages: [msg('c4', { is_root: true }), msg('r1')] });
    expect(shape(nestThreadInChannel(channel, t, { expanded: new Set(['c4']) }))).toEqual([
      'c1',
      'c2',
      'c3',
      'c4',
      '> r1',
      '[Verberg 1 antwoord]',
    ]);
  });

  it('does not touch the input arrays', () => {
    const window = [msg('c1'), msg('c2')];
    const t = thread();
    nestThreadInChannel(window, t, { expanded: new Set(['c2']) });
    expect(window.map((m) => m.post_id)).toEqual(['c1', 'c2']);
    expect(t.messages.map((m) => m.post_id)).toEqual(['c2', 'r1', 'r2']);
  });
});

describe('threadTimeline', () => {
  it('has nothing to show without a thread', () => {
    expect(shape(threadTimeline(null))).toEqual([]);
    expect(shape(threadTimeline(undefined))).toEqual([]);
  });

  it('indents every reply under the root, in thread order, folding nothing', () => {
    const timeline = threadTimeline(thread());
    expect(shape(timeline)).toEqual(['c2', '> r1', '> r2']);
    expect(ownGroup(timeline)?.collapse).toBeNull();
  });

  // The same group the window nests, so one thread cannot be drawn two ways.
  it('shapes the group the way the window nests it', () => {
    expect(ownGroup(threadTimeline(thread()))?.rows).toEqual(
      ownGroup(nestThreadInChannel(channel, thread(), { expanded: new Set(['c2']) }))?.rows,
    );
  });

  it('leaves a root-only thread as one row, outside any group', () => {
    const alone = thread({ messages: [msg('c2', { is_root: true })] });
    expect(shape(threadTimeline(alone))).toEqual(['c2']);
    expect(isThreadGroup(ownGroup(threadTimeline(alone))!)).toBe(false);
  });

  // A saved reply is the row the view scrolls to, and it is not the root.
  it('keeps a saved reply indented and marked', () => {
    const t = thread({ messages: [msg('c2', { is_root: true }), msg('r1', { is_saved: true })] });
    const rows = timelineRows(threadTimeline(t));
    expect(rows[1].indented).toBe(true);
    expect(rows[1].msg.is_saved).toBe(true);
  });
});

describe('timelineRows', () => {
  it('reads the group in place, between the channel rows around it', () => {
    const rows = timelineRows(nestThreadInChannel(channel, thread(), { expanded: new Set(['c2']) }));
    expect(rows.map((r) => r.msg.post_id)).toEqual(['c1', 'c2', 'r1', 'r2', 'c3', 'c4']);
  });
});

describe('foreign roots', () => {
  const withCount = (id: string, count: number): ThreadMessage => ({
    ...msg(id),
    reply_count: count,
  });

  it('folds a root that has replies, even without its thread', () => {
    const window = [msg('c1'), withCount('c2', 3), msg('c3')];
    expect(shape(nestThreadInChannel(window, null))).toEqual([
      'c1',
      'c2',
      '[Toon 3 antwoorden]',
      'c3',
    ]);
  });

  it('leaves a root without replies alone', () => {
    const window = [withCount('c1', 0), msg('c2')];
    expect(shape(nestThreadInChannel(window, null))).toEqual(['c1', 'c2']);
    expect(isThreadGroup(groupFor(nestThreadInChannel(window, null), 'c1')!)).toBe(false);
  });

  it('shows the replies once the thread is expanded and fetched', () => {
    const window = [withCount('c1', 2), msg('c2')];
    const fetched: NestableThread = {
      root_post_id: 'c1',
      messages: [msg('c1'), msg('r1'), msg('r2')],
    };
    const timeline = nestThreadInChannel(window, null, {
      expanded: new Set(['c1']),
      threads: new Map([['c1', fetched]]),
    });
    expect(shape(timeline)).toEqual(['c1', '> r1', '> r2', '[Verberg 2 antwoorden]', 'c2']);
  });

  it('keeps the window count while the thread is still loading', () => {
    const window = [withCount('c1', 5)];
    const timeline = nestThreadInChannel(window, null, { expanded: new Set(['c1']) });
    expect(groupFor(timeline, 'c1')?.collapse).toBe('Verberg 5 antwoorden');
    expect(groupFor(timeline, 'c1')?.rows).toHaveLength(1);
  });

  it('prefers the fetched thread count over the window snapshot', () => {
    const window = [withCount('c1', 9)];
    const fetched: NestableThread = { root_post_id: 'c1', messages: [msg('c1'), msg('r1')] };
    const timeline = nestThreadInChannel(window, null, {
      expanded: new Set(['c1']),
      threads: new Map([['c1', fetched]]),
    });
    expect(groupFor(timeline, 'c1')?.collapse).toBe('Verberg 1 antwoord');
  });

  it('drops the fold row when the fetched thread turns out to have no replies', () => {
    const window = [withCount('c1', 2)];
    const fetched: NestableThread = { root_post_id: 'c1', messages: [msg('c1')] };
    const timeline = nestThreadInChannel(window, null, {
      expanded: new Set(['c1']),
      threads: new Map([['c1', fetched]]),
    });
    expect(groupFor(timeline, 'c1')?.collapse).toBeNull();
  });

  it('takes the root from the fetched thread, so a reaction on it refreshes', () => {
    const window = [{ ...withCount('c1', 1), message: 'stale' }];
    const fetched: NestableThread = {
      root_post_id: 'c1',
      messages: [{ ...msg('c1'), message: 'fresh' }, msg('r1')],
    };
    const timeline = nestThreadInChannel(window, null, {
      expanded: new Set(['c1']),
      threads: new Map([['c1', fetched]]),
    });
    expect(groupFor(timeline, 'c1')?.rows[0].msg.message).toBe('fresh');
  });

  it('never folds the card own root as a foreign one', () => {
    // A loaded thread with no replies: the count in the window is stale.
    const window = [withCount('c1', 3)];
    const own: NestableThread = { root_post_id: 'c1', messages: [msg('c1')] };
    expect(shape(nestThreadInChannel(window, own))).toEqual(['c1']);
  });

  // The two paths meet here: the own group swallows the window rows its thread
  // carries, while the root beside it still folds on the window's own count.
  it('folds a neighbour beside the card own group, each on its own thread', () => {
    const window = [
      withCount('c1', 1),
      msg('c2'),
      msg('r2', { is_saved: true }),
      withCount('c3', 2),
    ];
    const own: NestableThread = {
      root_post_id: 'c2',
      messages: [msg('c2', { is_root: true }), msg('r1'), msg('r2', { is_saved: true })],
    };
    const timeline = nestThreadInChannel(window, own, {
      expanded: new Set(['c1']),
      threads: new Map([['c1', { root_post_id: 'c1', messages: [msg('c1'), msg('f1')] }]]),
    });
    expect(shape(timeline)).toEqual([
      'c1',
      '> f1',
      '[Verberg 1 antwoord]',
      'c2',
      '> r2',
      '[Toon 1 ander antwoord]',
      'c3',
      '[Toon 2 antwoorden]',
    ]);
    expect(timeline.filter((g) => g.own).map((g) => g.rootId)).toEqual(['c2']);
    expect(timelineRows(timeline).filter((r) => r.msg.is_saved)).toHaveLength(1);
  });

  it('opens several threads at once', () => {
    const window = [withCount('c1', 1), withCount('c2', 1)];
    const threads = new Map<string, NestableThread>([
      ['c1', { root_post_id: 'c1', messages: [msg('c1'), msg('r1')] }],
      ['c2', { root_post_id: 'c2', messages: [msg('c2'), msg('r2')] }],
    ]);
    const timeline = nestThreadInChannel(window, null, {
      expanded: new Set(['c1', 'c2']),
      threads,
    });
    expect(shape(timeline)).toEqual([
      'c1',
      '> r1',
      '[Verberg 1 antwoord]',
      'c2',
      '> r2',
      '[Verberg 1 antwoord]',
    ]);
  });
});
