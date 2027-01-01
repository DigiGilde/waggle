import { mount } from '@vue/test-utils';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { ref } from 'vue';

import { ApiError } from '../../api/client';
import type { AccountError } from '../../api/perAccount';
import type { PostvakRowData, UnreadState } from '../../api/unread';

vi.mock('../composer/MessageEditor.vue', async () => ({
  default: (await import('../composer/messageEditorStub')).default,
}));

vi.mock('vue-router', () => ({
  RouterLink: { name: 'RouterLink', props: ['to'], template: '<a><slot /></a>' },
  // EmptyState routes to /instellingen from its button.
  useRouter: () => ({ push: vi.fn() }),
}));

const groupByTeam = ref(false);
vi.mock('../../api/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/hooks')>()),
  useSettings: () => ({ data: { value: { group_unread_by_team: groupByTeam.value } } }),
}));

import UnreadListView from './UnreadListView.vue';

function state(overrides: Partial<UnreadState> = {}): UnreadState {
  return {
    rows: [],
    hasNoAccount: false,
    accounts: [{ id: 'a1', label: 'Rijksoverheid' }],
    isLoading: false,
    isAllFailed: false,
    accountErrors: [],
    refetch: vi.fn(),
    ...overrides,
  };
}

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
    priority: 'feed',
    priority_source: 'default',
    participant_ids: [],
    last_activity_at: 1000,
    accountId: 'a1',
    ...overrides,
  };
}

// PostvakRow calls the posts hooks unconditionally even in skeleton mode
// (React/Vue hooks cannot be called conditionally), so every mount needs a
// real QueryClient in scope.
function mountView(unread: UnreadState, rows: PostvakRowData[] = [], props: Record<string, unknown> = {}) {
  return mount(UnreadListView, {
    props: { unread, rows, emptyText: 'Niets ongelezen', accessibleLabel: 'Postvak', ...props },
    global: { plugins: [[VueQueryPlugin, { queryClient: new QueryClient() }]] },
  });
}

describe('UnreadListView', () => {
  it('renders a static skeleton with aria-busy while loading, no banner and no empty text', () => {
    const wrapper = mountView(state({ isLoading: true }));

    expect(wrapper.find('[data-testid="skeleton"]').exists()).toBe(true);
    expect(wrapper.find('nldd-banner').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Niets ongelezen');
  });

  it('shows the given empty-state text once loading has settled with nothing unread', () => {
    const wrapper = mountView(state({ isLoading: false, rows: [] }), [], {
      emptyText: 'Niets om mee te lezen',
      accessibleLabel: 'Meelezen',
    });

    expect(wrapper.find('[data-testid="skeleton"]').exists()).toBe(false);
    expect(wrapper.find('nldd-banner').exists()).toBe(false);
    expect(wrapper.find('nldd-list').attributes('accessible-label')).toBe('Meelezen');
    const empty = wrapper.find('nldd-list [data-testid="empty-state"]');
    expect(empty.attributes('text')).toBe('Niets om mee te lezen');
    expect(empty.attributes('slot')).toBe('empty');
    expect(empty.attributes('icon')).toBe('sparkles');
  });

  it('shows a critical banner instead of the empty state when every account failed', () => {
    const accountErrors: AccountError[] = [{ accountId: 'a1', label: 'Rijksoverheid', error: new Error('boom') }];
    const wrapper = mountView(state({ isLoading: false, isAllFailed: true, rows: [], accountErrors }));

    expect(wrapper.find('nldd-banner').attributes('variant')).toBe('critical');
    expect(wrapper.find('nldd-list').exists()).toBe(false);
    expect(wrapper.find('[data-testid="skeleton"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Niets ongelezen');
  });

  it.each([
    [new ApiError(502, null, 'x'), 'Mattermost is niet bereikbaar.'],
    [new ApiError(429, null, 'x'), 'Mattermost limiteert onze aanvragen. Probeer het over een paar minuten opnieuw.'],
    [new ApiError(401, null, 'x'), 'Ongelezen berichten kunnen niet worden geladen tot de Mattermost-koppeling is hersteld.'],
    // Once the sync has marked the token expired the server answers 404.
    [new ApiError(404, null, 'x'), 'Ongelezen berichten kunnen niet worden geladen tot de Mattermost-koppeling is hersteld.'],
  ])('says why no account answered: %o', (error, text) => {
    const accountErrors: AccountError[] = [{ accountId: 'a1', label: 'Rijksoverheid', error }];
    const wrapper = mountView(state({ isLoading: false, isAllFailed: true, rows: [], accountErrors }));

    expect(wrapper.find('nldd-banner').attributes('text')).toBe(text);
  });

  it('never renders the empty and the broken state the same way', () => {
    const empty = mountView(state({ isLoading: false, rows: [] }));

    const accountErrors: AccountError[] = [{ accountId: 'a1', label: 'Rijksoverheid', error: new Error('boom') }];
    const broken = mountView(state({ isLoading: false, isAllFailed: true, rows: [], accountErrors }));

    expect(empty.html()).not.toBe(broken.html());
    expect(empty.find('nldd-banner').exists()).toBe(false);
    expect(broken.find('nldd-banner').exists()).toBe(true);
  });

  it('welcomes a visitor with no linked account, instead of an empty list', () => {
    const wrapper = mountView(state({ isLoading: false, hasNoAccount: true, rows: [] }));

    // The copy lives in attributes on the NLDD host, not in the DOM text.
    const dialog = wrapper.find('nldd-inline-dialog');
    expect(dialog.exists()).toBe(true);
    expect(dialog.attributes('text')).toBe('Welkom bij Waggle');
    expect(wrapper.find('nldd-banner').exists()).toBe(false);
    expect(wrapper.find('nldd-list').exists()).toBe(false);
  });

  it('shows a non-blocking warning when only some accounts failed, and keeps the list', () => {
    const accountErrors: AccountError[] = [{ accountId: 'a2', label: 'Ander team', error: new Error('nope') }];
    const wrapper = mountView(state({ isLoading: false, rows: [], accountErrors }));

    const banner = wrapper.find('nldd-banner');
    expect(banner.attributes('variant')).toBe('warning');
    expect(banner.attributes('text')).toContain('Ander team');
    expect(wrapper.find('nldd-activity-indicator').exists()).toBe(true);
  });

  // NLDD reads this one with hasAttribute(), for which the string "false" is
  // true: a `false` binding would call the indicator complete while loading and
  // kill the 1000ms "this is taking long" signal it exists for.
  it('leaves the activity indicator incomplete while loading, without a "false" attribute', () => {
    expect(mountView(state({ isLoading: true })).find('nldd-activity-indicator').attributes('complete')).toBeUndefined();
    expect(mountView(state({ isLoading: false })).find('nldd-activity-indicator').attributes('complete')).toBe('true');
  });

  it('retries via the failed accounts refetch when the retry action fires', async () => {
    const refetch = vi.fn();
    const accountErrors: AccountError[] = [{ accountId: 'a1', label: 'Rijksoverheid', error: new Error('boom') }];
    const wrapper = mountView(state({ isLoading: false, isAllFailed: true, rows: [], accountErrors, refetch }));

    await wrapper.find('nldd-button').trigger('click');
    expect(refetch).toHaveBeenCalledOnce();
  });

  it('renders one row per item, each on its own key', () => {
    const wrapper = mountView(
      state({ isLoading: false }),
      [
        makeRow({ channel_id: 'c1', display_name: 'algemeen' }),
        makeRow({ channel_id: 'c2', display_name: 'security' }),
      ],
    );

    const rows = wrapper.findAll('li[data-card-id]');
    expect(rows).toHaveLength(2);
    expect(rows.map((li) => li.attributes('data-card-id'))).toEqual(['a1-c1', 'a1-c2']);
    expect(wrapper.text()).toContain('algemeen');
    expect(wrapper.text()).toContain('security');
  });
});

describe('the reserved icon column', () => {
  // Reserving it on a list where nothing draws in it put 44px of dead space
  // between the chevron and every channel name.
  it('collapses when no row in the list has an avatar or an icon', () => {
    const rows = [
      makeRow({ channel_type: 'O', team_id: null }),
      makeRow({ channel_id: 'c2', channel_type: 'O', team_id: null }),
    ];
    const wrapper = mountView(state({ isLoading: false, rows }), rows);

    expect(wrapper.find('ul').attributes('style')).toContain('--postvak-icon-slot: 0px');
  });

  it('is reserved for a channel row, which shows its team logo', () => {
    const rows = [makeRow({ channel_type: 'O', team_id: 't1' })];
    const wrapper = mountView(state({ isLoading: false, rows }), rows);

    expect(wrapper.find('ul').attributes('style') ?? '').not.toContain('--postvak-icon-slot');
  });

  it('is reserved as soon as one row has a face to show', () => {
    const rows = [
      makeRow({ channel_type: 'O' }),
      makeRow({ channel_id: 'c2', channel_type: 'D', participant_ids: ['u1'] }),
    ];
    const wrapper = mountView(state({ isLoading: false, rows }), rows);

    expect(wrapper.find('ul').attributes('style') ?? '').not.toContain('--postvak-icon-slot');
  });

  // A private channel with no team puts nothing in front of its name either.
  it('reserves nothing for a private channel without a team', () => {
    const rows = [makeRow({ channel_type: 'P', team_id: null })];
    const wrapper = mountView(state({ isLoading: false, rows }), rows);

    expect(wrapper.find('ul').attributes('style')).toContain('--postvak-icon-slot: 0px');
  });

  it('reserves the column for a group, which shows an icon rather than faces', () => {
    const rows = [makeRow({ channel_type: 'G', participant_ids: ['u2', 'u3'] })];
    const wrapper = mountView(state({ isLoading: false, rows }), rows);

    expect(wrapper.find('ul').attributes('style') ?? '').not.toContain('--postvak-icon-slot');
  });
});

describe('the server tabs', () => {
  const TWO = [
    { id: 'a1', label: 'Rijksoverheid' },
    { id: 'a2', label: 'Community' },
  ];
  const STORAGE_KEY = 'waggle:postvak-server-tab-v1';

  beforeEach(() => localStorage.clear());

  function twoServerRows() {
    return [
      makeRow({ channel_id: 'c1', display_name: 'algemeen', accountId: 'a1', unread_count: 3 }),
      makeRow({ channel_id: 'c2', display_name: 'forum', accountId: 'a2', unread_count: 4 }),
      makeRow({ channel_id: 'c3', display_name: 'beleid', accountId: 'a1', unread_count: 5 }),
    ];
  }

  function mountTwo(rows = twoServerRows()) {
    return mountView(state({ isLoading: false, accounts: TWO, rows }), rows);
  }

  function rowNames(wrapper: ReturnType<typeof mountView>) {
    return wrapper.findAll('li[data-card-id]').map((li) => li.find('button').attributes('aria-label')?.split(',')[0]);
  }

  async function chooseTab(wrapper: ReturnType<typeof mountView>, accountId: string) {
    const item = wrapper.find(`nldd-tab-bar-item[data-account-id="${accountId}"]`).element;
    // Dispatched on the bar itself, which carries the listener: events do not
    // reliably bubble through an nldd-* ancestor in happy-dom.
    wrapper.find('nldd-tab-bar').element.dispatchEvent(new CustomEvent('tab-change', { detail: { item } }));
    await wrapper.vm.$nextTick();
  }

  it('shows no tab bar and no heading with one server', () => {
    const rows = [makeRow()];
    const wrapper = mountView(state({ isLoading: false, rows }), rows);

    expect(wrapper.find('nldd-tab-bar').exists()).toBe(false);
    expect(wrapper.find('[role="tabpanel"]').exists()).toBe(false);
    expect(wrapper.find('h2').exists()).toBe(false);
  });

  it('shows "Alle servers" plus one tab per server, each with the unread sum of this page', () => {
    const wrapper = mountTwo();

    expect(wrapper.findAll('nldd-tab-bar-item').map((t) => t.attributes('text'))).toEqual([
      'Alle servers (12)',
      'Rijksoverheid (8)',
      'Community (4)',
    ]);
  });

  it('shows no count while the rows are still loading', () => {
    const wrapper = mountView(state({ isLoading: true, accounts: TWO, rows: [] }), []);

    expect(wrapper.findAll('nldd-tab-bar-item').map((t) => t.attributes('text'))).toEqual([
      'Alle servers',
      'Rijksoverheid',
      'Community',
    ]);
  });

  it('groups "Alle servers" under a heading per server, in account order', () => {
    const wrapper = mountTwo();

    expect(wrapper.findAll('h2').map((h) => h.text())).toEqual(['Rijksoverheid', 'Community']);
    const sections = wrapper.findAll('section');
    expect(sections[0].findAll('li[data-card-id]').map((li) => li.attributes('data-card-id'))).toEqual(['a1-c1', 'a1-c3']);
    expect(sections[1].findAll('li[data-card-id]').map((li) => li.attributes('data-card-id'))).toEqual(['a2-c2']);
  });

  it('gives a server without rows on this page no heading, but still a tab', () => {
    const rows = [makeRow({ accountId: 'a2' })];
    const wrapper = mountTwo(rows);

    expect(wrapper.findAll('h2').map((h) => h.text())).toEqual(['Community']);
    expect(wrapper.find('nldd-tab-bar-item[data-account-id="a1"]').attributes('text')).toBe('Rijksoverheid (0)');
  });

  // The heading carries it for the eye; a screen reader moving from row to row
  // skips headings, so two Town Squares would otherwise share a name.
  it('names the server in the heading, not on the row, but keeps it in the accessible name', () => {
    const wrapper = mountTwo();

    for (const li of wrapper.findAll('li[data-card-id]')) {
      expect(li.text()).not.toMatch(/Rijksoverheid|Community/);
      expect(li.find('button').attributes('aria-label')).toMatch(/Rijksoverheid|Community/);
    }
  });

  it('shows only the chosen server, without a heading, and remembers the choice', async () => {
    const wrapper = mountTwo();
    await chooseTab(wrapper, 'a2');

    expect(rowNames(wrapper)).toEqual(['forum']);
    expect(wrapper.find('h2').exists()).toBe(false);
    expect(wrapper.find('nldd-tab-bar-item[data-account-id="a2"]').attributes('current')).toBe('true');
    expect(wrapper.find('nldd-tab-bar-item[data-account-id=""]').attributes('current')).toBeUndefined();
    expect(localStorage.getItem(STORAGE_KEY)).toBe('a2');

    await chooseTab(wrapper, '');
    expect(rowNames(wrapper)).toEqual(['algemeen', 'beleid', 'forum']);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('opens on the remembered server tab', () => {
    localStorage.setItem(STORAGE_KEY, 'a1');
    const wrapper = mountTwo();

    expect(rowNames(wrapper)).toEqual(['algemeen', 'beleid']);
    expect(wrapper.find('nldd-tab-bar-item[data-account-id="a1"]').attributes('current')).toBe('true');
  });

  it('falls back to "Alle servers" when the remembered server is gone', () => {
    localStorage.setItem(STORAGE_KEY, 'gone');
    const wrapper = mountTwo();

    expect(wrapper.findAll('h2').map((h) => h.text())).toEqual(['Rijksoverheid', 'Community']);
    expect(wrapper.find('nldd-tab-bar-item[data-account-id=""]').attributes('current')).toBe('true');
  });

  it('still renders and switches tabs when storage throws', async () => {
    const denied = () => {
      throw new Error('denied');
    };
    vi.stubGlobal('localStorage', { getItem: denied, setItem: denied, removeItem: denied });
    try {
      const wrapper = mountTwo();
      expect(rowNames(wrapper)).toEqual(['algemeen', 'beleid', 'forum']);
      await chooseTab(wrapper, 'a2');
      expect(rowNames(wrapper)).toEqual(['forum']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('labels the list as the panel of the selected tab', async () => {
    const wrapper = mountTwo();
    const panel = () => wrapper.find('[role="tabpanel"]');
    const tabId = (accountId: string) => wrapper.find(`nldd-tab-bar-item[data-account-id="${accountId}"]`).attributes('id');

    expect(panel().attributes('aria-labelledby')).toBe(tabId(''));
    await chooseTab(wrapper, 'a2');
    expect(panel().attributes('aria-labelledby')).toBe(tabId('a2'));
  });

  it('reserves the icon column per server block, not for the whole page', () => {
    const rows = [
      makeRow({ channel_id: 'c1', accountId: 'a1', team_id: 't1' }),
      makeRow({ channel_id: 'c2', accountId: 'a2', team_id: null }),
    ];
    const wrapper = mountTwo(rows);

    const [first, second] = wrapper.findAll('ul');
    expect(first.attributes('style') ?? '').not.toContain('--postvak-icon-slot');
    expect(second.attributes('style')).toContain('--postvak-icon-slot: 0px');
  });

  it('shows the empty state on a server tab with nothing on this page', async () => {
    const rows = [makeRow({ accountId: 'a1' })];
    const wrapper = mountTwo(rows);
    await chooseTab(wrapper, 'a2');

    expect(wrapper.find('[data-testid="empty-state"]').attributes('text')).toBe('Niets ongelezen');
  });
});

describe('grouped by team', () => {
  const TWO = [
    { id: 'a1', label: 'Rijksoverheid' },
    { id: 'a2', label: 'Community' },
  ];

  beforeEach(() => {
    localStorage.clear();
    groupByTeam.value = true;
  });
  afterEach(() => {
    groupByTeam.value = false;
  });

  function channel(id: string, teamId: string, team: string, overrides: Partial<PostvakRowData> = {}) {
    return makeRow({ channel_id: id, display_name: id, team_id: teamId, team_display_name: team, ...overrides });
  }
  function dm(id: string, overrides: Partial<PostvakRowData> = {}) {
    return makeRow({ channel_id: id, display_name: id, channel_type: 'D', team_id: null, participant_ids: ['u1'], ...overrides });
  }
  function headings(wrapper: ReturnType<typeof mountView>) {
    return wrapper.findAll('h2').map((h) => h.text());
  }
  function blockIds(wrapper: ReturnType<typeof mountView>) {
    return wrapper.findAll('section').map((sec) => sec.findAll('li[data-card-id]').map((li) => li.attributes('data-card-id')));
  }

  it('is off by default: no team headings with one server', () => {
    groupByTeam.value = false;
    const rows = [channel('c1', 't1', 'Digitale Overheid'), dm('d1')];
    const wrapper = mountView(state({ isLoading: false, rows }), rows);

    expect(wrapper.find('h2').exists()).toBe(false);
    expect(wrapper.text()).toContain('Digitale Overheid');
  });

  it('heads each team by its name with one server, conversations last as "Directe berichten"', () => {
    const rows = [
      dm('d1'),
      channel('c1', 't1', 'Digitale Overheid'),
      channel('c2', 't2', 'Beleid'),
      channel('c3', 't1', 'Digitale Overheid'),
    ];
    const wrapper = mountView(state({ isLoading: false, rows }), rows);

    expect(headings(wrapper)).toEqual(['Digitale Overheid', 'Beleid', 'Directe berichten']);
  });

  it('orders blocks by their first row and keeps the row order inside a block', () => {
    const rows = [
      channel('c1', 't2', 'Beleid'),
      dm('d1'),
      channel('c2', 't1', 'Digitale Overheid'),
      channel('c3', 't2', 'Beleid'),
      makeRow({ channel_id: 'g1', display_name: 'g1', channel_type: 'G', team_id: null }),
      channel('c4', 't1', 'Digitale Overheid'),
    ];
    const wrapper = mountView(state({ isLoading: false, rows }), rows);

    expect(blockIds(wrapper)).toEqual([
      ['a1-c1', 'a1-c3'],
      ['a1-c2', 'a1-c4'],
      ['a1-d1', 'a1-g1'],
    ]);
  });

  it('combines team and server in one heading under "Alle servers"', () => {
    const rows = [
      channel('c1', 't1', 'Digitale Overheid', { accountId: 'a2' }),
      dm('d1', { accountId: 'a1' }),
      channel('c2', 't9', 'Algemeen', { accountId: 'a1' }),
      dm('d2', { accountId: 'a2' }),
    ];
    const wrapper = mountView(state({ isLoading: false, accounts: TWO, rows }), rows);

    expect(headings(wrapper)).toEqual([
      'Digitale Overheid · Community',
      'Algemeen · Rijksoverheid',
      'Directe berichten · Rijksoverheid',
      'Directe berichten · Community',
    ]);
  });

  it('heads by team alone on a server tab', () => {
    localStorage.setItem('waggle:postvak-server-tab-v1', 'a2');
    const rows = [
      channel('c1', 't1', 'Digitale Overheid', { accountId: 'a2' }),
      channel('c2', 't9', 'Algemeen', { accountId: 'a1' }),
      dm('d2', { accountId: 'a2' }),
    ];
    const wrapper = mountView(state({ isLoading: false, accounts: TWO, rows }), rows);

    expect(headings(wrapper)).toEqual(['Digitale Overheid', 'Directe berichten']);
  });

  it('gives a team without rows on this page no heading', () => {
    const rows = [dm('d1')];
    const wrapper = mountView(state({ isLoading: false, rows }), rows);

    expect(headings(wrapper)).toEqual(['Directe berichten']);
  });

  it('drops the team name and logo from a row, but keeps a DM avatar', () => {
    const rows = [channel('c1', 't1', 'Digitale Overheid'), dm('d1')];
    const wrapper = mountView(state({ isLoading: false, rows }), rows);

    const [team, direct] = wrapper.findAll('section');
    const row = team.get('li[data-card-id]');
    expect(row.text()).not.toContain('Digitale Overheid');
    // Still in the accessible name: the heading does not travel with the row.
    expect(row.get('button').attributes('aria-label')).toContain('Digitale Overheid');
    expect(row.find('nldd-avatar').exists()).toBe(false);
    expect(team.get('ul').attributes('style')).toContain('--postvak-icon-slot: 0px');
    expect(direct.find('nldd-avatar').attributes('src')).toContain('/api/mm/avatar/u1');
  });

});
