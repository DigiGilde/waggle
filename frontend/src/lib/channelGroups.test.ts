import { describe, expect, it } from 'vitest';

import type { AccountTarget } from '../api/mmCompose';
import type { Sidebar, SidebarCategory } from '../types/api';
import { groupChannels, type ChannelGroup } from './channelGroups';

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

describe('groupChannels with the arrangement of Mattermost', () => {
  function category(
    kind: SidebarCategory['kind'],
    channelIds: string[],
    overrides: Partial<SidebarCategory> = {},
  ): SidebarCategory {
    return {
      id: `cat-${kind}`,
      kind,
      display_name: `naam van ${kind}`,
      sorting: 'alpha',
      collapsed: false,
      channel_ids: channelIds,
      ...overrides,
    };
  }

  const sidebar = (categories: SidebarCategory[], teamOrder: string[] = []): Sidebar =>
    ({ team_order: teamOrder, teams: [{ team_id: 't1', categories }] });

  const arrange = (items: AccountTarget[], arrangement: Sidebar) =>
    groupChannels(items, [A1], { a1: arrangement });

  const sections = (group: ChannelGroup) => group.sections?.map((s) => [s.label, names(s.items)]);

  describe('the order of the teams', () => {
    const teams = ['Alfa', 'Bravo', 'Team 10', 'Team 2', 'Zulu'].map(
      (name) => channel(`in ${name}`, inTeam(name, name)),
    );
    const order = (teamOrder: string[]) =>
      arrange([direct('Noor'), channel('los', inTeam('', null)), ...teams], {
        team_order: teamOrder, teams: [],
      }).map((g) => g.label);

    it('follows the stored order, with the teams it does not name after those by name', () => {
      expect(order(['Zulu', 'Bravo'])).toEqual([
        'Zulu', 'Bravo', 'Alfa', 'Team 2', 'Team 10', 'Overige kanalen', 'Directe berichten',
      ]);
    });

    it('skips a team the reader has left', () => {
      expect(order(['weg', 'Zulu', 'ook weg', 'Alfa']).slice(0, 3)).toEqual(['Zulu', 'Alfa', 'Bravo']);
    });

    it('goes by name when nothing was ever dragged', () => {
      expect(order([]).slice(0, 5)).toEqual(['Alfa', 'Bravo', 'Team 2', 'Team 10', 'Zulu']);
    });
  });

  it('splits a team into its categories, in their own order', () => {
    const [team] = arrange(['a', 'b', 'c', 'd'].map((n) => channel(n)), sidebar([
      category('custom', ['d'], { id: 'cat-p', display_name: 'Projecten' }),
      category('favorites', ['b']),
      category('channels', ['a', 'c'], { collapsed: true }),
    ]));
    expect(team.sections).toMatchObject([
      { key: 'a1:t1:cat-p', label: 'Projecten', collapsed: false },
      { key: 'a1:t1:favorites', label: 'Favorieten', collapsed: false },
      { key: 'a1:t1:channels', label: 'Kanalen', collapsed: true },
    ]);
    expect(team.sections!.map((s) => names(s.items))).toEqual([['d'], ['b'], ['a', 'c']]);
    expect(names(team.items)).toEqual(['d', 'b', 'a', 'c']);
  });

  it.each(['', '  '])('never leaves a category without a name (%j)', (name) => {
    const [team] = arrange([channel('a'), channel('b')], sidebar([
      category('custom', ['a'], { display_name: name }), category('channels', ['b']),
    ]));
    expect(team.sections![0].label).toBe('Naamloze categorie');
  });

  describe('sorts a category', () => {
    const items = [
      channel('sprint 10', { last_post_at: 5 }),
      channel('alfa', { last_post_at: 1, muted: true }),
      channel('sprint 2', { last_post_at: 5 }),
      channel('zulu', { last_post_at: 9 }),
      channel('Bravo', { last_post_at: 7, muted: true }),
    ];
    const ids = ['zulu', 'Bravo', 'sprint 10', 'alfa', 'sprint 2'];

    it.each([
      ['alpha', ['sprint 2', 'sprint 10', 'zulu', 'alfa', 'Bravo']],
      ['recent', ['zulu', 'Bravo', 'sprint 2', 'sprint 10', 'alfa']],
      ['manual', ids],
    ] as const)('by %s', (sorting, expected) => {
      const [team] = arrange(items, sidebar([category('channels', ids, { sorting })]));
      // One category that remains stays flat, in its own sorting.
      expect(team.sections).toBeUndefined();
      expect(names(team.items)).toEqual(expected);
    });
  });

  it('puts a channel no category names with the channels, after a manual order', () => {
    const [team] = arrange(['nieuw 2', 'b', 'a', 'nieuw 1', 'ster'].map((n) => channel(n)), sidebar([
      category('favorites', ['ster']),
      category('channels', ['b', 'a'], { sorting: 'manual' }),
    ]));
    expect(sections(team)).toEqual([
      ['Favorieten', ['ster']], ['Kanalen', ['b', 'a', 'nieuw 1', 'nieuw 2']],
    ]);
  });

  it('adds a place for those at the end when the team has none', () => {
    const [team] = arrange([channel('nieuw'), channel('ster')], sidebar([category('favorites', ['ster'])]));
    expect(sections(team)).toEqual([['Favorieten', ['ster']], ['Kanalen', ['nieuw']]]);
    expect(team.sections![1]).toMatchObject({ key: 'a1:t1:channels', collapsed: false });
  });

  it('shows a channel two categories name once, in the first', () => {
    const [team] = arrange(['a', 'b', 'c'].map((n) => channel(n)), sidebar([
      category('favorites', ['a', 'b', 'a'], { sorting: 'manual' }),
      category('channels', ['b', 'c']),
    ]));
    expect(sections(team)).toEqual([['Favorieten', ['a', 'b']], ['Kanalen', ['c']]]);
  });

  it('skips an id that is not in the list, and a category that has nothing left', () => {
    const [team] = arrange([channel('a'), channel('b'), channel('c', inTeam('t2', 'Team 2'))], sidebar([
      category('custom', ['gearchiveerd'], { id: 'leeg' }),
      category('favorites', ['gearchiveerd', 'c', 'b']),
      category('channels', ['a']),
    ]));
    expect(sections(team)).toEqual([['Favorieten', ['b']], ['Kanalen', ['a']]]);
  });

  it('keys a category of Mattermost itself by its kind, since its id holds the user id', () => {
    const [team] = arrange([channel('a'), channel('b')], sidebar([
      category('favorites', ['a'], { id: 'favorites_gebruiker1_t1' }),
      category('channels', ['b'], { id: 'channels_gebruiker1_t1' }),
    ]));
    expect(team.sections!.map((s) => s.key)).toEqual(['a1:t1:favorites', 'a1:t1:channels']);
  });

  it('keeps two categories that would share a key apart', () => {
    const [team] = arrange(['a', 'b', 'c', 'd'].map((n) => channel(n)), sidebar([
      category('favorites', ['a']),
      category('favorites', ['b'], { id: 'cat-favorites-again' }),
      category('custom', ['c'], { id: 'channels' }),
      category('channels', ['d']),
    ]));
    expect(team.sections!.map((s) => s.key)).toEqual([
      'a1:t1:favorites', 'a1:t1:favorites:2', 'a1:t1:channels', 'a1:t1:channels:2',
    ]);
  });

  it('gives equal categories of two teams and two servers keys of their own', () => {
    const categories = [category('favorites', ['a']), category('channels', ['b'])];
    const both: Sidebar = {
      team_order: [], teams: ['t1', 't2'].map((team_id) => ({ team_id, categories })),
    };
    const items = ['a1', 'a2'].flatMap((accountId) => [
      ...['t1', 't2'].flatMap((t) => ['a', 'b'].map((n) => channel(n, { accountId, ...inTeam(t, t) }))),
      ...['a', 'b'].map((n) => direct(n, 0, { accountId })),
    ]);
    const groups = groupChannels(items, [A1, A2], { a1: both, a2: both });
    const keys = groups.flatMap((g) => [g.key, ...(g.sections ?? []).map((s) => s.key)]);
    expect(keys).toHaveLength(18);
    expect(new Set(keys).size).toBe(18);
  });

  it('sorts a team it says nothing about by name', () => {
    const groups = arrange(
      [channel('b'), channel('a', { muted: true }), channel('c')], { team_order: ['t1'], teams: [] },
    );
    expect(names(groups[0].items)).toEqual(['a', 'b', 'c']);
    expect(groups[0].sections).toBeUndefined();
  });

  it('leaves the channels without a team as they are', () => {
    const groups = arrange(
      ['b', 'a'].map((n) => channel(n, inTeam('', null))), sidebar([category('favorites', ['b'])]),
    );
    expect(groups.map((g) => [g.kind, names(g.items), g.sections])).toEqual([['other', ['a', 'b'], undefined]]);
  });

  describe('for the direct messages', () => {
    const conversations = [direct('Oud', 1), direct('Nieuw', 9), direct('Sam', 5), direct('Noor', 7)];

    it('puts the favourites first, each part newest first', () => {
      // A conversation can be a favourite in more than one team.
      const favorites = [category('favorites', ['Oud', 'a', 'Sam'], { sorting: 'manual' })];
      const [team, dm] = arrange([...conversations, channel('a'), channel('b')], {
        team_order: [], teams: ['t1', 't2'].map((team_id) => ({ team_id, categories: favorites })),
      });
      expect(sections(team)).toEqual([['Favorieten', ['a']], ['Kanalen', ['b']]]);
      expect(dm.sections!.map((s) => [s.key, s.label, s.collapsed, names(s.items)])).toEqual([
        ['a1:dm:favorites', 'Favorieten', false, ['Sam', 'Oud']],
        ['a1:dm:others', 'Overige gesprekken', false, ['Nieuw', 'Noor']],
      ]);
      expect(names(dm.items)).toEqual(['Sam', 'Oud', 'Nieuw', 'Noor']);
    });

    it.each([
      ['no', []],
      ['every', ['Oud', 'Nieuw', 'Sam', 'Noor']],
    ])('stays one list with %s conversation a favourite', (_, ids) => {
      const [dm] = arrange(conversations, sidebar([category('favorites', ids)]));
      expect(dm.sections).toBeUndefined();
      expect(names(dm.items)).toEqual(['Nieuw', 'Noor', 'Sam', 'Oud']);
    });

    it('counts the favorites only, not another category that names a conversation', () => {
      const [dm] = arrange(conversations, sidebar([category('custom', ['Sam'])]));
      expect(dm.sections).toBeUndefined();
    });
  });

  it.each([undefined, 'failed', 'loading'] as const)('falls back to names without one (%s)', (state) => {
    const items = [
      channel('b'), channel('a', { muted: true }), direct('Noor'), channel('z', inTeam('t0', 'Alfa')),
    ];
    expect(groupChannels(items, [A1], state && { a1: state })).toEqual(groupChannels(items, [A1]));
  });

  it('arranges one server and leaves the other alone', () => {
    const onA2 = { accountId: 'a2', accountLabel: 'Gemeente' };
    const items = ['a', 'b'].flatMap((n) => [channel(n), channel(n, onA2)]);
    const groups = groupChannels(items, [A1, A2], {
      a1: sidebar([category('channels', ['b', 'a'], { sorting: 'manual' })]), a2: 'failed',
    });
    expect(groups.map((g) => names(g.items))).toEqual([['b', 'a'], ['a', 'b']]);
  });
});
