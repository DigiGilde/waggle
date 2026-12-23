import { describe, expect, it } from 'vitest';

import type { ThreadMessage } from '../types/api';
import {
  EARLIER_SHOWN,
  blockItems,
  buildEntries,
  firstNew,
  footerRootIds,
  hiddenEarlier,
  openFooterRoots,
  shownReplies,
  type BlockChoices,
  type FetchedThreads,
  type ThreadBlock,
} from './threadBlocks';
import { buildStream, type StreamItem } from './unreadStream';

const T0 = Date.parse('2026-09-26T10:00:00Z');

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

const item = (m: ThreadMessage, unread = false): StreamItem => ({ msg: m, unread, tracked: unread });

const NO_CHOICES: BlockChoices = { toggledOpen: new Map(), followOverride: new Map() };
const NOTHING_FETCHED: FetchedThreads = { byId: new Map(), pendingIds: new Set(), failedIds: new Set() };

/** p1 roots an unlisted thread (followed or not), p2 is plain, p3 is unread. */
function channel(following: boolean | null, rootUnread: boolean) {
  const root = msg('p1', 1, { reply_count: 2, is_following: following, last_reply_at: '2026-09-26T10:05:00+00:00' });
  return {
    messages: [root, msg('p2', 2), msg('p3', 3)],
    unread_post_ids: rootUnread ? ['p1', 'p3'] : ['p3'],
    collapsed_threads: true,
  };
}

describe('footerRootIds', () => {
  it('names a root with replies the row does not list', () => {
    expect([...footerRootIds(channel(false, true), [])]).toEqual(['p1']);
  });

  it('leaves out a listed thread, which is a block of its own', () => {
    expect(footerRootIds(channel(false, true), ['p1']).size).toBe(0);
  });

  // Without Collapsed Reply Threads the replies are in the channel window.
  it('names nothing without Collapsed Reply Threads', () => {
    expect(footerRootIds({ ...channel(false, true), collapsed_threads: false }, []).size).toBe(0);
    expect(footerRootIds(undefined, []).size).toBe(0);
  });
});

describe('openFooterRoots', () => {
  const open = (c: ReturnType<typeof channel>, choices = NO_CHOICES) =>
    openFooterRoots(c, footerRootIds(c, []), choices);

  it('opens a followed thread whose own message is new', () => {
    expect(open(channel(true, true))).toEqual(['p1']);
  });

  it('leaves a followed thread in read history folded', () => {
    expect(open(channel(true, false))).toEqual([]);
  });

  it('leaves a thread you do not follow folded', () => {
    expect(open(channel(false, true))).toEqual([]);
    expect(open(channel(null, true))).toEqual([]);
  });

  it('lets a hand toggle win either way', () => {
    const folded: BlockChoices = { ...NO_CHOICES, toggledOpen: new Map([['p1', false]]) };
    const opened: BlockChoices = { ...NO_CHOICES, toggledOpen: new Map([['p1', true]]) };
    expect(open(channel(true, true), folded)).toEqual([]);
    expect(open(channel(false, false), opened)).toEqual(['p1']);
  });

  it('reads the follow state written in this visit before the window', () => {
    const followed: BlockChoices = { ...NO_CHOICES, followOverride: new Map([['p1', true]]) };
    expect(open(channel(false, true), followed)).toEqual(['p1']);
  });
});

describe('buildEntries', () => {
  function channelStream(c: ReturnType<typeof channel>) {
    return buildStream([{ threadId: null, root: null, messages: c.messages, unreadIds: c.unread_post_ids }]);
  }

  it('turns an unlisted root into a block and leaves the rest as messages', () => {
    const c = channel(false, true);
    const entries = buildEntries(channelStream(c), footerRootIds(c, []), [], NO_CHOICES, NOTHING_FETCHED);

    expect(entries.map((e) => e.key)).toEqual(['thread-p1', 'p2', 'p3']);
    const block = (entries[0] as { block: ThreadBlock }).block;
    expect(block).toMatchObject({
      replyCount: 2,
      newCount: 0,
      lastReplyAt: '2026-09-26T10:05:00+00:00',
      following: false,
      open: false,
      earlier: [],
      fresh: [],
    });
  });

  it('counts the fetched replies over the window snapshot, as context', () => {
    const c = channel(false, true);
    const fetched: FetchedThreads = {
      ...NOTHING_FETCHED,
      byId: new Map([['p1', { messages: [msg('p1', 1), msg('r1', 4), msg('r2', 5), msg('r3', 6)] }]]),
    };
    const [entry] = buildEntries(channelStream(c), footerRootIds(c, []), ['p1'], NO_CHOICES, fetched);
    const block = (entry as { block: ThreadBlock }).block;

    expect(block.replyCount).toBe(3);
    expect(block.open).toBe(true);
    expect(block.earlier.every((i) => !i.tracked && !i.unread)).toBe(true);
  });

  it('takes the last reply time from whichever is ahead, the fetch or the snapshot', () => {
    const at = (c: ReturnType<typeof channel>, replies: ThreadMessage[]) =>
      (
        buildEntries(channelStream(c), footerRootIds(c, []), ['p1'], NO_CHOICES, {
          ...NOTHING_FETCHED,
          byId: new Map([['p1', { messages: [msg('p1', 1), ...replies] }]]),
        })[0] as { block: ThreadBlock }
      ).block;
    const c = channel(false, true);

    // Answered in from here: the fetch knows a reply the snapshot does not.
    expect(at(c, [msg('r1', 4), msg('r2', 30)]).lastReplyAt).toBe(msg('r2', 30).posted_at);
    // Fetched before the latest reply came in.
    expect(at(c, [msg('r1', 4)]).lastReplyAt).toBe('2026-09-26T10:05:00+00:00');

    const untimed = { ...c, messages: [{ ...c.messages[0], last_reply_at: null }, ...c.messages.slice(1)] };
    expect(at(untimed, [msg('r1', 4)]).lastReplyAt).toBe(msg('r1', 4).posted_at);
    expect(at(untimed, []).lastReplyAt).toBeNull();
  });

  it('says a pending fetch is pending, and a failed one failed only once it is not retrying', () => {
    const c = channel(false, true);
    const roots = footerRootIds(c, []);
    const at = (fetched: FetchedThreads) =>
      (buildEntries(channelStream(c), roots, ['p1'], NO_CHOICES, fetched)[0] as { block: ThreadBlock }).block;

    expect(at({ ...NOTHING_FETCHED, pendingIds: new Set(['p1']) })).toMatchObject({ pending: true, failed: false });
    expect(at({ ...NOTHING_FETCHED, failedIds: new Set(['p1']) })).toMatchObject({ pending: false, failed: true });
    expect(
      at({ ...NOTHING_FETCHED, pendingIds: new Set(['p1']), failedIds: new Set(['p1']) }),
    ).toMatchObject({ pending: true, failed: false });
  });

  it('draws a listed thread open and followed, with its new replies counted', () => {
    const stream = buildStream([
      { threadId: null, root: null, messages: [msg('c1', 0)], unreadIds: [] },
      {
        threadId: 'ta',
        root: msg('ta', -10, { is_root: true }),
        messages: [msg('a1', 1), msg('a2', 2), msg('a3', 3)],
        unreadIds: ['a2', 'a3'],
      },
    ]);
    const entries = buildEntries(stream, new Set(), [], NO_CHOICES, NOTHING_FETCHED);
    const block = (entries.find((e) => e.kind === 'thread') as { block: ThreadBlock }).block;

    expect(block).toMatchObject({ rootId: 'ta', replyCount: 3, newCount: 2, following: true, open: true });
    expect(block.lastReplyAt).toBe(msg('a3', 3).posted_at);
    expect(block.earlier.map((i) => i.msg.post_id)).toEqual(['a1']);
    expect(firstNew(block)?.msg.post_id).toBe('a2');
  });
});

describe('what a block draws', () => {
  function block(read: number, unread: number, open = true): ThreadBlock {
    return {
      rootId: 'ta',
      root: item(msg('ta', 0, { is_root: true })),
      earlier: Array.from({ length: read }, (_, i) => item(msg(`r${i}`, i + 1))),
      fresh: Array.from({ length: unread }, (_, i) => item(msg(`n${i}`, read + i + 1), true)),
      replyCount: read + unread,
      newCount: unread,
      lastReplyAt: null,
      following: true,
      open,
      pending: false,
      failed: false,
    };
  }

  it(`shows up to ${EARLIER_SHOWN} read replies whole`, () => {
    expect(hiddenEarlier(block(EARLIER_SHOWN, 1), false)).toBe(0);
    expect(shownReplies(block(EARLIER_SHOWN, 1), false)).toHaveLength(EARLIER_SHOWN + 1);
  });

  it('folds the older read replies of a long thread until revealed', () => {
    const long = block(7, 2);
    expect(hiddenEarlier(long, false)).toBe(4);
    expect(shownReplies(long, false).map((i) => i.msg.post_id)).toEqual(['r4', 'r5', 'r6', 'n0', 'n1']);
    expect(hiddenEarlier(long, true)).toBe(0);
    expect(shownReplies(long, true)).toHaveLength(9);
  });

  // A folded unread reply is never drawn, so it can never be seen.
  it('draws only the root of a folded block', () => {
    const folded = block(2, 2, false);
    expect(shownReplies(folded, false)).toEqual([]);
    expect(blockItems(folded, false).map((i) => i.msg.post_id)).toEqual(['ta']);
  });

  it('puts "Nieuw" above the first unread reply, and nowhere without one', () => {
    expect(firstNew(block(2, 2))?.msg.post_id).toBe('n0');
    expect(firstNew(block(2, 0))).toBeUndefined();
  });
});
