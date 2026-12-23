import { describe, expect, it } from 'vitest';

import { matchesTokens, queryTokens, rankTargets } from './targetRanking';
import type { Target } from '../types/api';

function target(partial: Partial<Target> & Pick<Target, 'kind' | 'display_name'>): Target {
  return {
    channel_id: null,
    channel_type: null,
    team_id: null,
    team_display_name: null,
    mm_user_id: null,
    username: null,
    avatar_version: 0,
    last_viewed_at: 0,
    last_post_at: 0,
    muted: false,
    ...partial,
  };
}

const group = target({ kind: 'conversation', display_name: 'anne.devries, bert, robbert', channel_id: 'g1', channel_type: 'G' });
const dm = target({ kind: 'conversation', display_name: 'Anne de Vries', channel_id: 'd1', channel_type: 'D', username: 'anne.devries' });
const channel = target({ kind: 'channel', display_name: 'Anne en co', channel_id: 'c1', channel_type: 'O', team_display_name: 'Dev' });
const person = target({ kind: 'person', display_name: 'Anne Jansen', mm_user_id: 'u-aj', username: 'anne.jansen' });
const johanna = target({ kind: 'conversation', display_name: 'Johanna', channel_id: 'd2', channel_type: 'D' });

const ids = (ts: Target[]) => ts.map((t) => t.channel_id ?? t.mm_user_id);

describe('queryTokens', () => {
  it('lowercases and splits on whitespace', () => {
    expect(queryTokens('  Anne  DE ')).toEqual(['anne', 'de']);
    expect(queryTokens('   ')).toEqual([]);
  });
});

describe('matchesTokens', () => {
  it('matches a 1:1 conversation on its @username', () => {
    expect(matchesTokens(dm, ['anne.devries'])).toBe(true);
  });

  it('matches across the name and the team name', () => {
    expect(matchesTokens(channel, ['anne', 'dev'])).toBe(true);
    expect(matchesTokens(channel, ['anne', 'ops'])).toBe(false);
  });
});

describe('rankTargets', () => {
  it('leaves the recency order alone without a query', () => {
    const list = [group, channel, dm];
    expect(rankTargets(list, [])).toBe(list);
  });

  it('puts the 1:1 conversation above a more recent group conversation', () => {
    expect(ids(rankTargets([group, dm], ['anne.devries']))).toEqual(['d1', 'g1']);
  });

  it('orders 1:1 and people, then groups, then channels, keeping recency within each', () => {
    expect(ids(rankTargets([channel, group, person, dm], ['anne']))).toEqual(['u-aj', 'd1', 'g1', 'c1']);
  });

  it('ranks a match inside a word below every match at the start of one', () => {
    expect(ids(rankTargets([johanna, channel], ['an']))).toEqual(['c1', 'd2']);
  });

  it('counts a token after punctuation as the start of a word', () => {
    expect(ids(rankTargets([johanna, dm], ['devries', 'anne']))).toEqual(['d1', 'd2']);
  });

  describe('a muted channel or conversation', () => {
    const news = target({ kind: 'channel', display_name: 'Anne nieuws', channel_id: 'c2', channel_type: 'O' });
    const muted = (t: Target): Target => ({ ...t, muted: true });

    it('comes after its equals, however recent it is', () => {
      expect(ids(rankTargets([muted(channel), news], ['anne']))).toEqual(['c2', 'c1']);
    });

    it('stays above a match inside a word', () => {
      const inside = target({ kind: 'channel', display_name: 'Marianne', channel_id: 'c3', channel_type: 'O' });
      expect(ids(rankTargets([inside, muted(channel)], ['anne']))).toEqual(['c1', 'c3']);
    });

    it('stays above a kind that ranks lower', () => {
      expect(ids(rankTargets([channel, group, muted(dm)], ['anne']))).toEqual(['d1', 'g1', 'c1']);
    });

    it('keeps its place without a query', () => {
      expect(ids(rankTargets([muted(channel), news], []))).toEqual(['c1', 'c2']);
    });
  });
});
