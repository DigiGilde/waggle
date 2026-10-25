import { describe, expect, it } from 'vitest';

import type { PostvakRowData } from '../api/unread';
import { splitUnreadByPage } from './unreadPages';

function makeRow(overrides: Partial<PostvakRowData> = {}): PostvakRowData {
  return {
    channel_id: 'c1',
    channel_type: 'O',
    display_name: 'algemeen',
    team_id: 't1',
    unread_count: 3,
    mention_count: 0,
    muted: false,
    threads: [],
    participant_ids: [],
    priority: 'feed',
    priority_source: 'default',
    last_activity_at: 1000,
    accountId: 'a1',
    ...overrides,
  };
}

describe('splitUnreadByPage', () => {
  it('puts top-priority rows on the Postvak and the rest on Meelezen', () => {
    const rows = [
      makeRow({ channel_id: 'a', priority: 'top' }),
      makeRow({ channel_id: 'b', priority: 'feed' }),
      makeRow({ channel_id: 'c', priority: 'top' }),
    ];
    const { postvak, meelezen } = splitUnreadByPage(rows);
    expect(postvak.map((r) => r.channel_id)).toEqual(['a', 'c']);
    expect(meelezen.map((r) => r.channel_id)).toEqual(['b']);
  });

  it('preserves the incoming (server) order within each page', () => {
    const rows = [
      makeRow({ channel_id: 'x', priority: 'feed', mention_count: 1 }),
      makeRow({ channel_id: 'y', priority: 'feed', mention_count: 5 }),
    ];
    const { meelezen } = splitUnreadByPage(rows);
    expect(meelezen.map((r) => r.channel_id)).toEqual(['x', 'y']);
  });

  // Being named is worth the Postvak even in a channel you only follow along
  // with - and the row stays in Meelezen too, so nothing is moved behind the
  // user's back and nothing has to move back once the mention is read.
  it('shows a Meelezen row with an unread mention on both pages', () => {
    const rows = [
      makeRow({ channel_id: 'a', priority: 'feed', mention_count: 2 }),
      makeRow({ channel_id: 'b', priority: 'feed', mention_count: 0 }),
    ];

    const { postvak, meelezen } = splitUnreadByPage(rows);

    expect(postvak.map((r) => r.channel_id)).toEqual(['a']);
    expect(meelezen.map((r) => r.channel_id)).toEqual(['a', 'b']);
  });

  it('drops it from the Postvak again once the mention is read', () => {
    const read = [makeRow({ channel_id: 'a', priority: 'feed', mention_count: 0, unread_count: 5 })];

    const { postvak, meelezen } = splitUnreadByPage(read);

    expect(postvak).toEqual([]);
    expect(meelezen.map((r) => r.channel_id)).toEqual(['a']);
  });

  it('never lists a Postvak row twice, mention or not', () => {
    const rows = [makeRow({ channel_id: 'a', priority: 'top', mention_count: 3 })];

    const { postvak, meelezen } = splitUnreadByPage(rows);

    expect(postvak).toHaveLength(1);
    expect(meelezen).toEqual([]);
  });

  it('shows a hidden row with a mention on the Postvak only', () => {
    const rows = [
      makeRow({ channel_id: 'a', priority: 'hidden', mention_count: 1 }),
      makeRow({ channel_id: 'b', priority: 'hidden', mention_count: 0 }),
    ];

    const { postvak, meelezen } = splitUnreadByPage(rows);

    expect(postvak.map((r) => r.channel_id)).toEqual(['a']);
    expect(meelezen).toEqual([]);
  });

  it('returns empty pages for an empty list', () => {
    expect(splitUnreadByPage([])).toEqual({ postvak: [], meelezen: [] });
  });
});
