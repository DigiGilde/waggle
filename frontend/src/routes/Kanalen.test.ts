import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, nextTick, ref, type Ref } from 'vue';
import type { Router } from 'vue-router';

import type { AllTargetsState, SidebarState } from '../api/mmCompose';
import type { PostvakRowData } from '../api/unread';

const { useAllTargets, useSidebars, useUnread } = vi.hoisted(() => ({
  useAllTargets: vi.fn(),
  useSidebars: vi.fn(),
  useUnread: vi.fn(),
}));
vi.mock('../api/mmCompose', () => ({ useAllTargets, useSidebars }));
vi.mock('../api/unread', async (original) => ({ ...(await original<object>()), useUnread }));
vi.mock('../components/PageBanners.vue', () => ({ default: { name: 'PageBanners', template: '<i />' } }));
vi.mock('../components/PageShell.vue', () => ({
  default: { name: 'PageShell', props: ['title', 'parent', 'sheetPanel'], template: '<div slot="main"><slot /></div>' },
}));
vi.mock('../components/channel/ChannelView.vue', () => ({
  default: {
    name: 'ChannelView',
    props: ['accountId', 'channelId', 'anchorId', 'unread', 'hiddenPanels', 'sheetPanel'],
    template: '<div slot="main">{{ channelId }}</div>',
  },
}));

import { ApiError } from '../api/client';
import {
  arranged,
  category,
  channelRouter,
  NOOR,
  ON_A2,
  OPS,
  target,
  targetsState,
  TWO_ACCOUNTS,
  unreadIn,
} from '../components/channel/testTargets';
import { hidePanel, isPanelHidden, PANEL_NAME, type PanelId } from '../stores/hiddenPanels';
import { setSideBySide } from '../stores/menuPanel';
import { resetSearchOverlay, useSearchOverlay } from '../stores/searchOverlay';
import Kanalen from './Kanalen.vue';

const ALL = 248 + 280 + 440;
const MENU = 249;
const ITEMS = [target('algemeen'), target('random'), target('ops', OPS), NOOR];

const TEAMS = '/kanalen';
const TEAM = '/kanalen/a1/team/t1';
const CHANNEL = '/kanalen/a1/random';

let router: Router;
let targets: Ref<AllTargetsState>;
let unread: PostvakRowData[];
/** What a test puts here. Any other server answers at once, with no arrangement. */
let arrangements: Ref<Record<string, SidebarState>>;
const retrySidebars = vi.fn();
let measure: (width: number) => Promise<void>;

async function mountPage(path: string, state: Partial<AllTargetsState> = {}) {
  targets = ref(targetsState({ items: ITEMS, ...state })) as Ref<AllTargetsState>;
  useAllTargets.mockReturnValue(targets);
  useUnread.mockReturnValue(ref({ rows: unread }));
  useSidebars.mockImplementation((ids: () => string[]) => computed(() => ({
    byAccount: Object.fromEntries(
      ids().map((id) => [id, arrangements.value[id] ?? { team_order: [], teams: [] }]),
    ),
    retryFailed: retrySidebars,
  })));
  await router.push(path);
  return mount({ template: '<RouterView />' }, { attachTo: document.body, global: { plugins: [router] } });
}

type Page = Awaited<ReturnType<typeof mountPage>>;

async function go(path: string) {
  await router.push(path);
  await flushPromises();
}

const PLACE: Record<string, string> = { 'primary-sidebar': 'teams', 'secondary-sidebar': 'channels', 'main': 'main' };
const panes = (page: Page) =>
  Array.from(page.get('nldd-navigation-split-view').element.children, (pane) => PLACE[pane.slot]);
const pane = (page: Page, slot: string) => page.get(`nldd-navigation-split-view > [slot="${slot}"]`);
const names = (page: Page, slot: string) =>
  pane(page, slot).findAll('nldd-text-cell').map((cell) => cell.attributes('text'));
const channel = (page: Page) => page.getComponent({ name: 'ChannelView' }).props();
const shell = (page: Page) => page.getComponent({ name: 'PageShell' }).props();
const bar = (page: Page, slot: string) => pane(page, slot).get('nldd-top-title-bar');

async function search(page: Page, value: string) {
  page.get('nldd-search-field').element.dispatchEvent(new CustomEvent('input', { detail: { value } }));
  await nextTick();
}

enableAutoUnmount(afterEach);

describe('Kanalen', () => {
  beforeEach(() => {
    for (const panel of Object.keys(PANEL_NAME) as PanelId[]) hidePanel(panel, false);
    setSideBySide(true);
    resetSearchOverlay();
    unread = [];
    arrangements = ref({});
    retrySidebars.mockReset();
    router = channelRouter(Kanalen);
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: false } as MediaQueryList);
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(ALL + MENU);
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
        measure = async (width) => {
          callback([{ contentRect: { width } }]);
          await nextTick();
        };
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('adds a panel for the team that is picked, and one for the channel', async () => {
    const page = await mountPage(TEAMS);
    expect(panes(page)).toEqual(['teams', 'main']);
    expect(names(page, 'primary-sidebar')).toEqual(['Beheer en Operatie', 'Digitale Overheid', 'Directe berichten']);
    expect(pane(page, 'main').get('nldd-inline-dialog').attributes('text')).toBe('Kies een team');
    expect(bar(page, 'primary-sidebar').attributes('heading-level')).toBe('1');

    await go(TEAM);
    expect(panes(page)).toEqual(['teams', 'channels', 'main']);
    expect(names(page, 'secondary-sidebar')).toEqual(['algemeen', 'random']);
    expect(pane(page, 'main').get('nldd-inline-dialog').attributes('text')).toBe('Kies een kanaal of gesprek');
    expect(bar(page, 'secondary-sidebar').attributes('heading-level')).toBe('1');

    await go(CHANNEL);
    expect(panes(page)).toEqual(['teams', 'channels', 'main']);
    expect(channel(page)).toEqual({ accountId: 'a1', channelId: 'random', hiddenPanels: [], sheetPanel: undefined });
    expect(page.findAll('[current]').map((row) => row.get('nldd-text-cell').attributes('text')))
      .toEqual(['Digitale Overheid', 'random']);
    expect(page.find('[heading-level="1"]').exists()).toBe(false);
  });

  it('opens a channel at the message in its address, and anew for another one', async () => {
    const [one, other] = ['a'.repeat(26), 'b'.repeat(26)];
    const page = await mountPage(`${CHANNEL}?bericht=${one}`);
    const first = pane(page, 'main').element;
    expect(channel(page).anchorId).toBe(one);
    await go(`${CHANNEL}?bericht=${other}`);
    expect(channel(page).anchorId).toBe(other);
    expect(pane(page, 'main').element).not.toBe(first);
  });

  it('has what is unread in the panels and on the page of the channel', async () => {
    unread = [...unreadIn({ channel_id: 'random' }, { channel_id: 'ops', unread_count: 2 }).values()];
    const page = await mountPage(CHANNEL);
    const counts = (slot: string) => pane(page, slot).findAll('nldd-badge').map((b) => b.attributes('number'));
    expect(counts('primary-sidebar')).toEqual(['2', '3']);
    expect(counts('secondary-sidebar')).toEqual(['3']);
    expect(channel(page).unread).toEqual(unread[0]);

    await go('/kanalen/a1/algemeen');
    expect(channel(page).unread).toBeUndefined();
  });

  it('starts a channel anew when the next one is opened', async () => {
    const page = await mountPage(CHANNEL);
    const first = pane(page, 'main').element;
    await go('/kanalen/a1/algemeen');
    expect(channel(page).channelId).toBe('algemeen');
    expect(pane(page, 'main').element).not.toBe(first);
  });

  it('keeps what was typed and how far the lists were opened', async () => {
    const many = Array.from({ length: 250 }, (_, i) => target(`kanaal-${i}`));
    const page = await mountPage(TEAMS, { items: [...many, target('ops', OPS)] });
    await search(page, 'kanaal');
    await pane(page, 'primary-sidebar').get('nldd-button[text="Toon meer"]').trigger('click');
    await go(TEAM);
    await pane(page, 'secondary-sidebar').get('nldd-button[text="Toon meer"]').trigger('click');
    await go('/kanalen/a1/team/t2');
    expect(names(page, 'secondary-sidebar')).toEqual(['ops']);
    await go(TEAM);

    expect(page.get('nldd-search-field').attributes('value')).toBe('kanaal');
    expect(names(page, 'primary-sidebar')).toHaveLength(200);
    expect(names(page, 'secondary-sidebar')).toHaveLength(200);
  });

  it('names the server of the team when there is more than one', async () => {
    const server = (page: Page) => bar(page, 'secondary-sidebar').attributes('supporting-text');
    expect(server(await mountPage(TEAM))).toBeUndefined();
    const items = [...ITEMS, target('raad', ON_A2)];
    expect(server(await mountPage('/kanalen/a2/team/t1', { items, accounts: TWO_ACCOUNTS }))).toBe('Gemeente');
  });

  describe('hiding a panel', () => {
    it('leaves the others, and offers it on the next one', async () => {
      const page = await mountPage(CHANNEL);
      await pane(page, 'primary-sidebar').get('[data-panel-button="teams"]').trigger('click');
      expect(panes(page)).toEqual(['channels', 'main']);
      const show = pane(page, 'secondary-sidebar').get('[data-panel-button="teams"]');
      expect(show.attributes('text')).toBe('Teams tonen');

      await pane(page, 'secondary-sidebar').get('[data-panel-button="channels"]').trigger('click');
      expect(panes(page)).toEqual(['main']);
      expect(channel(page).hiddenPanels).toEqual(['teams', 'channels']);
    });

    it('is possible once something was picked in it', async () => {
      const hideButtons = () => page.findAll('nldd-icon-button').map((b) => b.attributes('data-panel-button'));
      const page = await mountPage(TEAMS);
      expect(hideButtons()).toEqual([]);
      await go(TEAM);
      expect(hideButtons()).toEqual(['teams']);
      await go(CHANNEL);
      expect(hideButtons()).toEqual(['teams', 'channels']);
    });

    it('has the menu back on the first panel', async () => {
      hidePanel('menu', true);
      const page = await mountPage(CHANNEL);
      expect(pane(page, 'primary-sidebar').find('nldd-icon-button[data-panel-button="menu"]').exists()).toBe(true);
      expect(channel(page).hiddenPanels).toEqual([]);
    });
  });

  describe('without room for every panel', () => {
    it('leaves out the teams, with a way back to them', async () => {
      const page = await mountPage(CHANNEL);
      expect(bar(page, 'secondary-sidebar').attributes('back-text')).toBeUndefined();
      await measure(ALL - 1);
      expect(panes(page)).toEqual(['channels', 'main']);
      expect(bar(page, 'secondary-sidebar').attributes('back-text')).toBe('Teams');
      bar(page, 'secondary-sidebar').element.dispatchEvent(new CustomEvent('back'));
      await flushPromises();
      expect(router.currentRoute.value.path).toBe(TEAMS);
      expect(panes(page)).toEqual(['teams', 'main']);
    });

    it.each([
      [ALL + MENU - 1, false, ['channels', 'main']],
      [ALL, true, ['teams', 'channels', 'main']],
      [ALL - 1, true, ['channels', 'main']],
    ])('starts from the width of the window, less the menu (%i, hidden: %s)', async (width, menuHidden, shown) => {
      vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width);
      hidePanel('menu', menuHidden);
      expect(panes(await mountPage(CHANNEL))).toEqual(shown);
    });
  });

  describe('on a narrow screen', () => {
    beforeEach(() => setSideBySide(false));

    it('has each as a page, which opens what stands before it on a wide one', async () => {
      const page = await mountPage(TEAMS);
      expect(panes(page)).toEqual(['main']);
      expect(shell(page)).toEqual({ title: 'Kanalen', parent: undefined, sheetPanel: undefined });

      await go(TEAM);
      expect(panes(page)).toEqual(['main']);
      expect(shell(page)).toEqual({
        title: 'Digitale Overheid',
        parent: { text: 'Kanalen', to: { name: 'channels' } },
        sheetPanel: 'teams',
      });

      await go(CHANNEL);
      expect(panes(page)).toEqual(['main']);
      expect(channel(page).sheetPanel).toBe('channels');
    });

    it('opens the teams from a channel that is in none of them', async () => {
      expect(channel(await mountPage('/kanalen/a1/gearchiveerd')).sheetPanel).toBe('teams');
    });

    it('hides nothing', async () => {
      for (const panel of Object.keys(PANEL_NAME) as PanelId[]) hidePanel(panel, true);
      const page = await mountPage(TEAM);
      expect(shell(page).title).toBe('Digitale Overheid');
      expect(page.find('[data-panel-button]').exists()).toBe(false);
    });
  });

  describe('opened by its address', () => {
    const NONE = { items: [], isLoading: true };

    it('has the panel for the team of a channel ready while that loads', async () => {
      const page = await mountPage(CHANNEL, NONE);
      expect(panes(page)).toEqual(['teams', 'channels', 'main']);
      expect(pane(page, 'secondary-sidebar').get('nldd-activity-indicator').attributes('text')).toBe('Kanalen laden...');
      targets.value = targetsState({ items: ITEMS });
      await nextTick();
      expect(names(page, 'secondary-sidebar')).toEqual(['algemeen', 'random']);
    });

    it('waits for the server it is on', async () => {
      const page = await mountPage('/kanalen/a2/team/t1', {
        accounts: TWO_ACCOUNTS, isPartial: true, pendingAccountIds: ['a2'],
      });
      expect(pane(page, 'secondary-sidebar').find('nldd-activity-indicator').exists()).toBe(true);
    });

    it('has no such panel for a channel that is in none of them', async () => {
      const page = await mountPage('/kanalen/a1/gearchiveerd');
      expect(panes(page)).toEqual(['teams', 'main']);
      expect(channel(page).channelId).toBe('gearchiveerd');
    });

    it('says that a team is not there, or could not be loaded', async () => {
      const said = (page: Page) => pane(page, 'secondary-sidebar').get('nldd-inline-dialog').attributes('text');
      expect(said(await mountPage('/kanalen/a1/team/weg'))).toBe('Dit team is niet gevonden.');

      const refetch = vi.fn();
      const page = await mountPage('/kanalen/a2/team/t1', {
        accounts: TWO_ACCOUNTS,
        accountErrors: [{ accountId: 'a2', label: 'Gemeente', error: new ApiError(502, null, 'x') }],
        refetch,
      });
      expect(said(page)).toBe('De kanalen en gesprekken konden niet worden geladen.');
      await pane(page, 'secondary-sidebar').get('nldd-button[text="Opnieuw proberen"]').trigger('click');
      expect(refetch).toHaveBeenCalledOnce();
    });

    it.each([
      ['no team', TEAMS, NONE],
      ['a team that is gone', '/kanalen/a1/team/weg', undefined],
    ])('asks to pick nothing with %s', async (_, path, targets) => {
      const page = await mountPage(path, targets);
      expect(pane(page, 'main').find('nldd-inline-dialog').exists()).toBe(false);
    });
  });

  describe('with the arrangement of Mattermost', () => {
    const loading = (page: Page, slot: string) => pane(page, slot).findAll('nldd-activity-indicator').length;
    const teams = (page: Page) => names(page, 'primary-sidebar');

    it('shows the teams in the order of the reader, and the sections of the one that is open', async () => {
      arrangements.value = arranged([category('favorites', ['random'])], ['t1']);
      const page = await mountPage(CHANNEL);
      expect(teams(page)).toEqual(['Digitale Overheid', 'Beheer en Operatie', 'Directe berichten']);
      expect(pane(page, 'secondary-sidebar').findAll('nldd-title-cell').map((cell) => cell.attributes('text')))
        .toEqual(['Favorieten', 'Kanalen']);
    });

    it('waits for it, so no row moves once it is drawn', async () => {
      arrangements.value = { a1: 'loading' };
      const page = await mountPage(CHANNEL);
      expect([teams(page), loading(page, 'primary-sidebar')]).toEqual([[], 1]);
      expect([names(page, 'secondary-sidebar'), loading(page, 'secondary-sidebar')]).toEqual([[], 1]);
      expect(channel(page).channelId).toBe('random');

      arrangements.value = arranged([category('channels', ['random', 'algemeen'])]);
      await nextTick();
      expect([teams(page).length, loading(page, 'primary-sidebar')]).toEqual([3, 0]);
      expect(names(page, 'secondary-sidebar')).toEqual(['random', 'algemeen']);
    });

    it('goes by name when it did not load, without a word about it', async () => {
      arrangements.value = { a1: 'failed' };
      const page = await mountPage(TEAM);
      expect(teams(page)).toEqual(['Beheer en Operatie', 'Digitale Overheid', 'Directe berichten']);
      expect(names(page, 'secondary-sidebar')).toEqual(['algemeen', 'random']);
      expect(page.find('nldd-banner').exists()).toBe(false);
    });

    it('does not keep the search waiting', async () => {
      arrangements.value = { a1: 'loading' };
      const page = await mountPage(TEAMS);
      await search(page, 'random');
      expect([teams(page), loading(page, 'primary-sidebar')]).toEqual([['random'], 0]);
      await search(page, '');
      expect([teams(page), loading(page, 'primary-sidebar')]).toEqual([[], 1]);
    });

    it('draws the server that has one while another waits', async () => {
      arrangements.value = { a2: 'loading' };
      const page = await mountPage(TEAMS, { items: [...ITEMS, target('raad', ON_A2)], accounts: TWO_ACCOUNTS });
      expect([teams(page).length, loading(page, 'primary-sidebar')]).toEqual([3, 1]);
      await go('/kanalen/a2/raad');
      expect(loading(page, 'secondary-sidebar')).toBe(1);
      await go(CHANNEL);
      expect(loading(page, 'secondary-sidebar')).toBe(0);
    });

    it('does not wait for a server without a single channel', async () => {
      arrangements.value = { a1: 'loading' };
      const page = await mountPage(TEAMS, { items: [] });
      expect(loading(page, 'primary-sidebar')).toBe(0);
      expect(pane(page, 'primary-sidebar').get('nldd-inline-dialog').attributes('text'))
        .toBe('Geen kanalen of gesprekken gevonden.');
    });

    it('asks for a failed one again along with the channels', async () => {
      const refetch = vi.fn();
      const page = await mountPage(TEAMS, {
        isAllFailed: true,
        accountErrors: [{ accountId: 'a1', label: 'Rijksoverheid', error: new ApiError(502, null, 'x') }],
        refetch,
      });
      await pane(page, 'primary-sidebar').get('nldd-banner nldd-button').trigger('click');
      expect(refetch).toHaveBeenCalledOnce();
      expect(retrySidebars).toHaveBeenCalledOnce();
    });
  });

  describe('"/"', () => {
    async function press() {
      useSearchOverlay().open();
      await flushPromises();
      expect(useSearchOverlay().isOpen.value).toBe(false);
    }
    const focused = () => document.activeElement?.tagName;

    it('goes to the search over all channels, and opens no list filter', async () => {
      await mountPage(CHANNEL);
      await press();
      expect(focused()).toBe('NLDD-SEARCH-FIELD');
      expect(router.currentRoute.value.path).toBe(CHANNEL);
    });

    it('closes a list filter left open on the page before, and stays where it is', async () => {
      hidePanel('teams', true);
      setSideBySide(false);
      useSearchOverlay().open();
      await mountPage(CHANNEL);
      await flushPromises();
      expect(useSearchOverlay().isOpen.value).toBe(false);
      expect(router.currentRoute.value.path).toBe(CHANNEL);
      expect(isPanelHidden('teams')).toBe(true);
    });

    it('brings back the teams when those were hidden', async () => {
      hidePanel('teams', true);
      const page = await mountPage(CHANNEL);
      await press();
      expect(panes(page)).toEqual(['teams', 'channels', 'main']);
      expect(focused()).toBe('NLDD-SEARCH-FIELD');
    });

    it.each([['no room for them', true], ['one panel at a time', false]])(
      'goes to the teams where there is %s, hidden or not',
      async (_, sideBySide) => {
        hidePanel('teams', true);
        setSideBySide(sideBySide);
        await mountPage(CHANNEL);
        await measure(ALL - 1);
        await press();
        expect(router.currentRoute.value.path).toBe(TEAMS);
        expect(focused()).toBe('NLDD-SEARCH-FIELD');
        expect(isPanelHidden('teams')).toBe(true);
      },
    );
  });
});
