import { describe, expect, it } from 'vitest';

import type { AccountTarget } from '../api/mmCompose';
import { groupChannels } from './channelGroups';

const A1 = { id: 'a1', label: 'Rijksoverheid' };
const A2 = { id: 'a2', label: 'Gemeente' };

function channel(name: string, overrides: Partial<AccountTarget> = {}): AccountTarget {
  return {
    kind: 'channel',
    channel_id: name,
    channel_type: 'O',
    display_name: name,
    team_id: 't1',
    team_display_name: 'Team 1',
    avatar_version: 0,
    last_post_at: 0,
    last_viewed_at: 0,
    muted: false,
    accountId: 'a1',
    accountLabel: 'Rijksoverheid',
    ...overrides,
  };
}

function direct(name: string, lastPostAt = 0, overrides: Partial<AccountTarget> = {}) {
  return channel(name, {
    kind: 'conversation',
    channel_type: 'D',
    team_id: null,
    team_display_name: null,
    last_post_at: lastPostAt,
    ...overrides,
  });
}

const inTeam = (id: string, name: string | null) => ({ team_id: id, team_display_name: name });
const names = (items: AccountTarget[]) => items.map((t) => t.display_name);

describe('groupChannels', () => {
  it('orders teams by name, then the channels without a team, then direct messages', () => {
    const groups = groupChannels([
      direct('Noor'),
      channel('los', inTeam('', null)),
      channel('b', inTeam('t10', 'Team 10')),
      channel('c', { ...inTeam('t2', 'Team 2'), channel_type: 'P' }),
      direct('Noor, Sam', 0, { channel_type: 'G' }),
    ], [A1]);

    expect(groups.map((g) => [g.key, g.label])).toEqual([
      ['a1:t2', 'Team 2'],
      ['a1:t10', 'Team 10'],
      ['a1:none', 'Overige kanalen'],
      ['a1:dm', 'Directe berichten'],
    ]);
    expect(names(groups[3].items)).toEqual(['Noor', 'Noor, Sam']);
  });

  it('says what a group is, and of which team and server', () => {
    const groups = groupChannels(
      [direct('Noor'), channel('los', inTeam('', null)), channel('a')], [A1],
    );
    expect(groups.map((g) => [g.kind, g.teamId, g.accountId])).toEqual([
      ['team', 't1', 'a1'],
      ['other', null, 'a1'],
      ['direct', null, 'a1'],
    ]);
  });

  it('follows the order of the accounts and keeps equal ids on two servers apart', () => {
    const onA2 = { accountId: 'a2', accountLabel: 'Gemeente' };
    const items = [channel('gedeeld'), direct('Noor'), channel('gedeeld', onA2)];

    const groups = groupChannels(items, [A2, A1]);
    expect(groups.map((g) => [g.key, g.accountLabel])).toEqual([
      ['a2:t1', 'Gemeente'], ['a1:t1', 'Rijksoverheid'], ['a1:dm', 'Rijksoverheid'],
    ]);
    expect(groups[0].items).toEqual([items[2]]);
    expect(groups[1].items).toEqual([items[0]]);
  });

  it('sorts channels by name, numbers by value', () => {
    const [team] = groupChannels(
      ['sprint 10', 'Zeta', 'sprint 2', 'alfa'].map((n) => channel(n, { last_post_at: n.length })),
      [A1],
    );
    expect(names(team.items)).toEqual(['alfa', 'sprint 2', 'sprint 10', 'Zeta']);
  });

  it('sorts direct messages by last post, then by name', () => {
    const [dm] = groupChannels(
      [direct('Sam 10', 5), direct('Oud', 1), direct('Sam 2', 5), direct('Nieuw', 9)],
      [A1],
    );
    expect(names(dm.items)).toEqual(['Nieuw', 'Sam 2', 'Sam 10', 'Oud']);
  });

  it('keeps two teams with the same name apart', () => {
    const groups = groupChannels(
      [channel('a', inTeam('t1', 'Team')), channel('b', inTeam('t2', 'Team'))], [A1],
    );
    expect(groups.map((g) => g.key)).toEqual(['a1:t1', 'a1:t2']);
  });

  it('puts a channel of a team without a known name with the rest', () => {
    const groups = groupChannels([channel('a', inTeam('t9', null))], [A1]);
    expect(groups.map((g) => g.key)).toEqual(['a1:none']);
  });

  it('copes with accents, leading spaces and an empty name', () => {
    const [team] = groupChannels(
      ['zebra', 'évaluatie', ' voorop', '', 'fiets', 'eend'].map((n) => channel(n)), [A1],
    );
    expect(names(team.items)).toEqual(['', ' voorop', 'eend', 'évaluatie', 'fiets', 'zebra']);
  });

  it('leaves its input alone and returns nothing for nothing', () => {
    const items = [channel('b'), channel('a')];
    groupChannels(items, [A1]);
    expect(names(items)).toEqual(['b', 'a']);
    expect(groupChannels([], [A1])).toEqual([]);
  });
});
