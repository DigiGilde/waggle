import { describe, expect, it } from 'vitest';

import type { ThreadMessage } from '../types/api';
import { EMPTY_HISTORY, mergeLatest, prependPage, type ChannelHistory } from './channelHistory';

const START = Date.parse('2026-12-01T09:00:00Z');

/** Message `n`, one minute after message `n - 1`. */
function msg(n: number, text = `bericht ${n}`, at = n): ThreadMessage {
  return {
    post_id: `p${n}`,
    message: text,
    author_id: 'u1',
    author_username: 'sam',
    author_display_name: 'Sam Jansen',
    author_avatar_version: 0,
    posted_at: new Date(START + at * 60_000).toISOString(),
    is_root: false,
    is_saved: false,
    attachments: [],
    reactions: [],
    reply_count: 0,
  };
}

function range(from: number, to: number): ThreadMessage[] {
  return Array.from({ length: to - from + 1 }, (_, i) => msg(from + i));
}

function ids(history: ChannelHistory | 'gap'): string[] {
  if (history === 'gap') throw new Error('unexpected gap');
  return history.messages.map((m) => m.post_id);
}

describe('prependPage', () => {
  it('puts an older page before what is held and takes its has_earlier', () => {
    const held = { messages: range(31, 60), hasEarlier: true };
    const out = prependPage(held, { messages: range(1, 30), has_earlier: false });
    expect(ids(out)).toEqual(range(1, 60).map((m) => m.post_id));
    expect(out.hasEarlier).toBe(false);
  });

  it('does not draw a message twice when the page overlaps what is held', () => {
    const held = { messages: range(30, 40), hasEarlier: true };
    const out = prependPage(held, { messages: range(20, 31), has_earlier: true });
    expect(ids(out)).toEqual(range(20, 40).map((m) => m.post_id));
    expect(out.hasEarlier).toBe(true);
  });
});

describe('mergeLatest', () => {
  it('starts from the page when nothing is held', () => {
    const out = mergeLatest(EMPTY_HISTORY, { messages: range(31, 60), has_earlier: true });
    expect(ids(out)).toEqual(range(31, 60).map((m) => m.post_id));
    expect((out as ChannelHistory).hasEarlier).toBe(true);
  });

  it('adds what arrived after the newest message held', () => {
    const held = { messages: range(1, 60), hasEarlier: false };
    const out = mergeLatest(held, { messages: range(33, 62), has_earlier: true });
    expect(ids(out)).toEqual(range(1, 62).map((m) => m.post_id));
    // The page says "there is more before me", which is what is already held.
    expect((out as ChannelHistory).hasEarlier).toBe(false);
  });

  it('keeps has_earlier of the paged-back end', () => {
    const held = { messages: range(11, 60), hasEarlier: true };
    const out = mergeLatest(held, { messages: range(33, 62), has_earlier: true });
    expect((out as ChannelHistory).hasEarlier).toBe(true);
  });

  it('takes an edit from the page', () => {
    const held = { messages: range(1, 40), hasEarlier: false };
    const page = [...range(11, 39), msg(40, 'aangepast')];
    const out = mergeLatest(held, { messages: page, has_earlier: true });
    expect((out as ChannelHistory).messages.at(-1)?.message).toBe('aangepast');
    expect(ids(out)).toHaveLength(40);
  });

  it('drops a message the page no longer carries', () => {
    const held = { messages: range(1, 40), hasEarlier: false };
    const page = range(10, 40).filter((m) => m.post_id !== 'p25');
    const out = mergeLatest(held, { messages: page, has_earlier: true });
    expect(ids(out)).not.toContain('p25');
    expect(ids(out)).toHaveLength(39);
  });

  it('reports a gap when more arrived than the page holds', () => {
    const held = { messages: range(1, 30), hasEarlier: false };
    expect(mergeLatest(held, { messages: range(41, 70), has_earlier: true })).toBe('gap');
  });

  it('replaces everything with a page that is the whole channel', () => {
    const held = { messages: range(1, 30), hasEarlier: true };
    const out = mergeLatest(held, { messages: range(41, 45), has_earlier: false });
    expect(ids(out)).toEqual(range(41, 45).map((m) => m.post_id));
    expect((out as ChannelHistory).hasEarlier).toBe(false);
  });

  it('empties when the channel is emptied', () => {
    const held = { messages: range(1, 3), hasEarlier: false };
    const out = mergeLatest(held, { messages: [], has_earlier: false });
    expect(ids(out)).toEqual([]);
  });

  it('keeps a held message that shares the timestamp of the oldest on the page', () => {
    // Mattermost orders on a millisecond timestamp alone, so two posts in the
    // same millisecond can fall on either side of a page boundary.
    const twin = msg(99, 'zelfde milliseconde', 10);
    const held = { messages: [...range(1, 9), twin, ...range(10, 20)], hasEarlier: false };
    const out = mergeLatest(held, { messages: range(10, 22), has_earlier: true });
    expect(ids(out)).toEqual([...range(1, 9), twin, ...range(10, 22)].map((m) => m.post_id));
  });

  it('takes the page whole when it reaches back past everything held', () => {
    const held = { messages: range(50, 60), hasEarlier: true };
    const out = mergeLatest(held, { messages: range(40, 62), has_earlier: true });
    expect(ids(out)).toEqual(range(40, 62).map((m) => m.post_id));
    expect((out as ChannelHistory).hasEarlier).toBe(true);
  });
});
