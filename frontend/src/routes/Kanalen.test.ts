import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref, type Ref } from 'vue';
import type { Router } from 'vue-router';

import type { AllTargetsState } from '../api/mmCompose';

const { useAllTargets } = vi.hoisted(() => ({ useAllTargets: vi.fn() }));
vi.mock('../api/mmCompose', () => ({ useAllTargets }));
vi.mock('../components/PageBanners.vue', () => ({ default: { name: 'PageBanners', template: '<i />' } }));
vi.mock('../components/PageShell.vue', () => ({
  default: { name: 'PageShell', props: ['title', 'parent'], template: '<div slot="main"><slot /></div>' },
}));
vi.mock('../components/channel/ChannelView.vue', () => ({
  default: {
    name: 'ChannelView',
    props: ['accountId', 'channelId', 'hiddenPanels', 'sheetPanel'],
    emits: ['openSheet'],
    template: '<div slot="main">{{ channelId }}</div>',
  },
}));

import { ApiError } from '../api/client';
import {
  channelRouter,
  NOOR,
  ON_A2,
  OPS,
  target,
  targetsState,
  TWO_ACCOUNTS,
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
let measure: (width: number) => Promise<void>;

async function mountPage(path: string, state: Partial<AllTargetsState> = {}) {
  targets = ref(targetsState({ items: ITEMS, ...state })) as Ref<AllTargetsState>;
  useAllTargets.mockReturnValue(targets);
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
const back = (page: Page) => page.find('[data-testid="panel-back"]');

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
    expect(pane(page, 'primary-sidebar').find('h1').exists()).toBe(true);

    await go(TEAM);
    expect(panes(page)).toEqual(['teams', 'channels', 'main']);
    expect(names(page, 'secondary-sidebar')).toEqual(['algemeen', 'random']);
    expect(pane(page, 'main').get('nldd-inline-dialog').attributes('text')).toBe('Kies een kanaal of gesprek');
    expect(pane(page, 'secondary-sidebar').find('h1').exists()).toBe(true);

    await go(CHANNEL);
    expect(panes(page)).toEqual(['teams', 'channels', 'main']);
    expect(channel(page)).toEqual({ accountId: 'a1', channelId: 'random', hiddenPanels: [], sheetPanel: undefined });
    expect(page.findAll('[current]').map((row) => row.get('nldd-text-cell').attributes('text')))
      .toEqual(['Digitale Overheid', 'random']);
    expect(page.find('h1').exists()).toBe(false);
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
    const server = (page: Page) => pane(page, 'secondary-sidebar').get('nldd-title').attributes('supporting-text');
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
      expect(back(page).exists()).toBe(false);
      await measure(ALL - 1);
      expect(panes(page)).toEqual(['channels', 'main']);
      expect(back(page).attributes('text')).toBe('Teams');
      await back(page).trigger('click');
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

    const sheet = () => document.querySelector('body > nldd-sheet');
    /** The panel in the sheet that shows. */
    const step = () => sheet()!.querySelector('nldd-page:not([hidden])')!;
    const inStep = () =>
      Array.from(step().querySelectorAll('nldd-text-cell'), (cell) => cell.getAttribute('text'));
    async function pick(text: string) {
      const row = Array.from(step().querySelectorAll('nldd-list-item'))
        .find((item) => item.querySelector(`nldd-text-cell[text="${text}"]`))!;
      row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await flushPromises();
    }
    async function openSheet(page: Page) {
      page.getComponent({ name: 'ChannelView' }).vm.$emit('openSheet');
      await flushPromises();
    }

    it('has the lists as pages, and a channel with the panels over it', async () => {
      const page = await mountPage(TEAMS);
      expect(panes(page)).toEqual(['main']);
      expect(shell(page)).toEqual({ title: 'Kanalen', parent: undefined });
      expect(sheet()).toBeNull();

      await go(TEAM);
      expect(panes(page)).toEqual(['main']);
      expect(shell(page)).toEqual({ title: 'Digitale Overheid', parent: { text: 'Kanalen', to: { name: 'channels' } } });

      await go(CHANNEL);
      expect(panes(page)).toEqual(['main']);
      expect(channel(page).sheetPanel).toBe('channels');
      expect(sheet()!.hasAttribute('open')).toBe(false);
    });

    it('goes from one channel to another', async () => {
      const page = await mountPage(CHANNEL);
      await openSheet(page);
      expect(inStep()).toEqual(['algemeen', 'random']);
      await pick('algemeen');
      expect(router.currentRoute.value.path).toBe('/kanalen/a1/algemeen');
      expect(sheet()!.hasAttribute('open')).toBe(false);
    });

    it('closes for the channel that is open, which stays as it was', async () => {
      const page = await mountPage(CHANNEL);
      await openSheet(page);
      const push = vi.spyOn(router, 'push');
      await pick('random');
      expect(sheet()!.hasAttribute('open')).toBe(false);
      expect(push).not.toHaveBeenCalled();
    });

    it('goes by way of the teams to one in another team, and starts anew the next time', async () => {
      const page = await mountPage(CHANNEL);
      await openSheet(page);
      await back();
      expect(inStep()).toEqual(['Beheer en Operatie', 'Digitale Overheid', 'Directe berichten']);
      expect(document.activeElement).toBe(step().querySelector('[current]'));

      await pick('Beheer en Operatie');
      expect(inStep()).toEqual(['ops']);
      expect(router.currentRoute.value.path).toBe(CHANNEL);
      await openSheet(page);
      expect(inStep()).toEqual(['algemeen', 'random']);
    });

    const back = async () => {
      step().querySelector('nldd-top-title-bar')!.dispatchEvent(new CustomEvent('back'));
      await flushPromises();
    };

    it('starts the list of another team at its top', async () => {
      await openSheet(await mountPage(CHANNEL));
      const list = step();
      await back();
      await pick('Beheer en Operatie');
      expect(step()).not.toBe(list);
    });

    it('knows the open channel after the lists came in anew', async () => {
      await openSheet(await mountPage(CHANNEL));
      await back();
      await pick('Digitale Overheid');
      targets.value = targetsState({ items: ITEMS.map((t) => ({ ...t })) });
      await flushPromises();
      const push = vi.spyOn(router, 'push');
      await pick('random');
      expect(push).not.toHaveBeenCalled();
    });

    it('focuses the panel with the teams where a search stands in for their list', async () => {
      const page = await mountPage(CHANNEL);
      await openSheet(page);
      await back();
      step().querySelector('nldd-search-field')!.dispatchEvent(new CustomEvent('input', { detail: { value: 'ops' } }));
      await flushPromises();
      await pick('ops');
      await openSheet(page);
      await back();
      expect(inStep()).toEqual(['ops']);
      expect(document.activeElement).toBe(step());
    });

    it('starts at the teams for a channel that is in none of them', async () => {
      const page = await mountPage('/kanalen/a1/gearchiveerd');
      expect(channel(page).sheetPanel).toBe('teams');
      await openSheet(page);
      expect(inStep()).toEqual(['Beheer en Operatie', 'Digitale Overheid', 'Directe berichten']);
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
