import { describe, expect, it } from 'vitest';

import type { ChannelHeader, SearchHit } from '../types/api';
import { appendOlder, mergeHits, olderTargets, wordsFirst, type AccountHits } from './searchMerge';

/** Minute `n` the way a message writes it, and the way a cursor does. */
const START = Date.parse('2026-12-01T09:00:00Z');
const posted = (n: number) => new Date(START + n * 60_000).toISOString().replace('Z', '000+00:00');
const cursor = (n: number) => new Date(START + n * 60_000).toISOString().replace('Z', '000Z');

function hit(id: string, minute: number, channelId = 'c1'): SearchHit {
  return {
    exact: true,
    channel_id: channelId,
    card: null,
    message: {
      post_id: id,
      message: `bericht ${id}`,
      author_id: 'u1',
      author_username: 'sam',
      author_display_name: 'Sam Jansen',
      author_avatar_version: 0,
      posted_at: posted(minute),
      is_root: true,
      root_id: '',
      is_saved: false,
      attachments: [],
      reactions: [],
      reply_count: 0,
    },
  };
}

function header(id: string, name: string): ChannelHeader {
  return {
    channel_id: id,
    channel_type: 'O',
    display_name: name,
    participant_ids: [],
    team_id: 't1',
  };
}

function account(id: string, hits: SearchHit[], olderCursor: string | null = null): AccountHits {
  return {
    accountId: id,
    label: `Server ${id}`,
    hits,
    channels: { c1: header('c1', `Algemeen ${id}`) },
    olderCursor,
    alsoFound: [],
  };
}

const ids = (accounts: AccountHits[]) => mergeHits(accounts).hits.map((h) => h.message.post_id);

describe('mergeHits', () => {
  it('is empty and complete without servers or without hits', () => {
    const nothing = { hits: [], cutoff: null, heldBack: 0 };
    expect(mergeHits([])).toEqual(nothing);
    expect(mergeHits([account('a', []), account('b', [])])).toEqual(nothing);
  });

  it('puts the hits of all servers newest first, each with where it is from', () => {
    const a = account('a', [hit('a9', 9), hit('a1', 1)]);
    const b = account('b', [hit('b5', 5)]);
    const { hits, cutoff, heldBack } = mergeHits([a, b]);
    expect(hits.map((h) => [h.message.post_id, h.accountId, h.accountLabel, h.channel?.display_name]))
      .toEqual([
        ['a9', 'a', 'Server a', 'Algemeen a'],
        ['b5', 'b', 'Server b', 'Algemeen b'],
        ['a1', 'a', 'Server a', 'Algemeen a'],
      ]);
    expect(cutoff).toBeNull();
    expect(heldBack).toBe(0);
  });

  it('passes the channel id and the card on, and null for an undescribed channel', () => {
    const card = { id: 'k1', track: 'todo' as const, completed: false };
    const [merged] = mergeHits([account('a', [{ ...hit('a1', 1, 'c404'), card }])]).hits;
    expect(merged).toMatchObject({ channelId: 'c404', channel: null, card });
  });

  it('says of each hit whether it holds the words as typed', () => {
    const { hits } = mergeHits([account('a', [hit('a2', 2), { ...hit('a1', 1), exact: false }])]);
    expect(hits.map((h) => h.exact)).toEqual([true, false]);
  });

  it('shows one server down to and including the hit its cursor names', () => {
    const { hits, cutoff, heldBack } = mergeHits([account('a', [hit('a9', 9), hit('a5', 5)], cursor(5))]);
    expect(hits).toHaveLength(2);
    expect(cutoff).toBe(cursor(5));
    expect(heldBack).toBe(0);
  });

  it('stops at the newest cursor and counts what it holds back', () => {
    const a = account('a', [hit('a9', 9), hit('a6', 6)], cursor(6));
    const b = account('b', [hit('b8', 8), hit('b6', 6), hit('b5', 5), hit('b2', 2)], cursor(2));
    const c = account('c', [hit('c7', 7), hit('c1', 1)]);
    const merged = mergeHits([a, b, c]);
    expect(merged.hits.map((h) => h.message.post_id)).toEqual(['a9', 'b8', 'c7', 'a6', 'b6']);
    expect(merged.cutoff).toBe(cursor(6));
    expect(merged.heldBack).toBe(3);
  });

  it('counts the cursor of a server whose hits were all dropped', () => {
    const merged = mergeHits([account('a', [], cursor(6)), account('b', [hit('b5', 5)])]);
    expect(merged).toEqual({ hits: [], cutoff: cursor(6), heldBack: 1 });
  });

  it('compares instants, not their text', () => {
    const early = { ...hit('a1', 0) };
    early.message = { ...early.message, posted_at: '2026-12-01T10:30:00+02:00' };
    expect(ids([account('a', [early]), account('b', [hit('b0', 0)])])).toEqual(['b0', 'a1']);
  });

  it('keeps one order at the same instant, whichever server comes first', () => {
    const a = account('a', [hit('a-z', 3), hit('a-b', 3)]);
    const b = account('b', [hit('b1', 3)]);
    expect(ids([a, b])).toEqual(['a-z', 'a-b', 'b1']);
    expect(ids([b, a])).toEqual(['a-z', 'a-b', 'b1']);
  });

  it('leaves its input alone', () => {
    const a = account('a', [hit('a1', 1), hit('a9', 9)]);
    mergeHits([a]);
    expect(a.hits.map((h) => h.message.post_id)).toEqual(['a1', 'a9']);
  });
});

describe('wordsFirst', () => {
  const form = (id: string, minute: number) => ({ ...hit(id, minute), exact: false });

  it('puts the hits with the words as typed first, each part newest first', () => {
    const newestFirst = mergeHits([
      account('a', [form('a9', 9), hit('a7', 7), form('a1', 1)]),
      account('b', [hit('b8', 8), form('b5', 5), hit('b2', 2)]),
    ]).hits;
    expect(wordsFirst(newestFirst).map((h) => h.message.post_id)).toEqual([
      'b8', 'a7', 'b2', 'a9', 'b5', 'a1',
    ]);
    expect(newestFirst[0].message.post_id).toBe('a9');
  });
});

describe('olderTargets', () => {
  it('is nobody when every server is complete', () => {
    expect(olderTargets([])).toEqual([]);
    expect(olderTargets([account('a', [hit('a1', 1)])])).toEqual([]);
  });

  it('is the server that keeps the cutoff up', () => {
    const accounts = [account('a', [], cursor(2)), account('b', [], cursor(6)), account('c', [])];
    expect(olderTargets(accounts)).toEqual(['b']);
  });

  it('is every server at the cutoff, however it is written', () => {
    const accounts = [account('a', [], cursor(6)), account('b', [], posted(6))];
    expect(olderTargets(accounts)).toEqual(['a', 'b']);
  });
});

describe('appendOlder', () => {
  it('puts the page behind what is held and takes its cursor', () => {
    const held = account('a', [hit('a9', 9), hit('a8', 8)], cursor(8));
    const next = appendOlder(held, {
      hits: [hit('a7', 7), hit('a6', 6)],
      channels: {},
      older_cursor: cursor(6),
      also_found: [],
    });
    expect(next.hits.map((h) => h.message.post_id)).toEqual(['a9', 'a8', 'a7', 'a6']);
    expect(next.olderCursor).toBe(cursor(6));
    expect(held.hits).toHaveLength(2);
  });

  it('draws no message twice', () => {
    const held = account('a', [hit('a9', 9), hit('a8', 8)], cursor(8));
    const next = appendOlder(held, {
      hits: [hit('a8', 8), hit('a7', 7), hit('a7', 7)],
      channels: {},
      older_cursor: null,
      also_found: [],
    });
    expect(next.hits.map((h) => h.message.post_id)).toEqual(['a9', 'a8', 'a7']);
  });

  it('is complete after an empty last page', () => {
    const held = account('a', [hit('a9', 9)], cursor(9));
    const next = appendOlder(held, { hits: [], channels: {}, older_cursor: null, also_found: [] });
    expect(next.hits).toEqual(held.hits);
    expect(next.olderCursor).toBeNull();
  });

  it('adds channels, but never a blank header over a name', () => {
    const next = appendOlder(account('a', [], cursor(9)), {
      hits: [],
      channels: { c1: header('c1', ''), c2: header('c2', ''), c3: header('c3', 'Één 🙂') },
      older_cursor: null,
      also_found: [],
    });
    expect(next.channels.c1.display_name).toBe('Algemeen a');
    expect(next.channels.c2.display_name).toBe('');
    expect(next.channels.c3.display_name).toBe('Één 🙂');
  });

  it('keeps whatever else the account carries', () => {
    const held = { ...account('a', [], cursor(9)), status: 'done' };
    const page = { hits: [], channels: {}, older_cursor: null, also_found: [] };
    expect(appendOlder(held, page).status).toBe('done');
  });

  it('adds the forms of the page behind those it has, each once', () => {
    const held = { ...account('a', [], cursor(9)), alsoFound: ['afspraken', 'reünies'] };
    const page = {
      hits: [],
      channels: {},
      older_cursor: null,
      also_found: ['afgesproken', 'afspraken'],
    };
    expect(appendOlder(held, page).alsoFound).toEqual(['afspraken', 'reünies', 'afgesproken']);
    expect(held.alsoFound).toHaveLength(2);
  });
});
