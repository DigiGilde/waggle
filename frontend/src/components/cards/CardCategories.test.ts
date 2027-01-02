import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';

vi.mock('../PageShell.vue', () => ({
  default: {
    name: 'PageShell',
    props: ['title', 'hiddenPanels', 'sheetPanel'],
    template: '<div slot="main"><slot name="toolbar" /><slot /></div>',
  },
}));

vi.mock('./CardPage.vue', () => ({
  default: {
    name: 'CardPage',
    props: ['cardId', 'parent', 'isBesideList', 'hiddenPanels', 'sheetPanel', 'previous', 'next', 'tourStep'],
    emits: ['step', 'tourClose'],
    template: '<div slot="main"><slot /></div>',
  },
}));

import type { CardContentLookup } from '../../api/cardContent';
import { installDocumentTitle } from '../../lib/documentTitle';
import { hidePanel, PANEL_NAME, type PanelId } from '../../stores/hiddenPanels';
import { setSideBySide } from '../../stores/menuPanel';
import { isSheetOpen, onSheetClosed, openSheet, sheetPanel } from '../../stores/panelSheet';
import type { Card } from '../../types/api';
import { click, sheet, step, stepBack, TestSheet } from '../panels/testSheet';
import { nogTeDoenCardListConfig, readingListCardListConfig, sectionBySlug } from './cardListConfig';
import CardCategories from './CardCategories.vue';

const MENU = 249;
const BOTH = 248 + 1 + 721;

const doeNu = { started_at: '2026-01-01T00:00:00Z', completed_at: null, bubble_up_at: null, is_bubbled: false, position: 1 };
const CARDS = ['a', 'b'].map((id, i) => ({
  ...doeNu, id, position: -i, account_id: 'acc', source_data: { channel_name: 'algemeen' },
})) as Card[];
const CONTENT = {
  content: (id: string) => ({ message: `bericht ${id}`, author_display_name: id.toUpperCase(), attachments: [] }),
  isMissing: () => false,
} as unknown as CardContentLookup;
const DOE_NU = sectionBySlug(nogTeDoenCardListConfig, '');
const BACKLOG = sectionBySlug(nogTeDoenCardListConfig, 'backlog');

let router: Router;
let measure: (width: number) => Promise<void>;

async function mountPanes(props: Record<string, unknown> = {}, path = '/nog-te-doen') {
  await router.push(path);
  return mount(CardCategories, {
    props: { title: 'Nog te doen', config: nogTeDoenCardListConfig, category: DOE_NU, cards: CARDS, content: CONTENT, query: '', ...props },
    slots: { default: '<p>de kaarten</p>' },
    attachTo: document.body,
    global: { plugins: [router] },
  });
}
type Panes = Awaited<ReturnType<typeof mountPanes>>;

const panel = (panes: Panes) => panes.find('nldd-page[slot="primary-sidebar"]');
const rows = (panes: Panes) =>
  panes.findAll('nldd-list-item').map((row) => row.findAll('nldd-text-cell').map((c) => c.attributes('text')).join(' '));
const shell = (panes: Panes) => panes.getComponent({ name: 'PageShell' }).props();
const messages = (panes: Panes) => panes.find('nldd-page[slot="secondary-sidebar"]');
const cardPage = (panes: Panes) => panes.getComponent({ name: 'CardPage' });
const buttonsIn = (panes: Panes) =>
  panel(panes).findAll('[data-panel-button]').map((b) => b.attributes('data-panel-button'));

enableAutoUnmount(afterEach);

describe('CardCategories', () => {
  beforeEach(() => {
    for (const id of Object.keys(PANEL_NAME) as PanelId[]) hidePanel(id, false);
    setSideBySide(true);
    isSheetOpen.value = false;
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/nog-te-doen/:category?', name: 'nog-te-doen', component: { template: '<i />' }, meta: { title: 'Nog te doen' } },
        { path: '/nog-te-doen/:category/:cardId', name: 'nog-te-doen-message', component: { template: '<i />' }, meta: { title: 'Bericht - Nog te doen', parent: 'nog-te-doen' } },
        { path: '/leeslijst/:category?', name: 'reading-list', component: { template: '<i />' } },
        { path: '/', component: { template: '<i />' } },
      ],
    });
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(BOTH + MENU);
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

  it('puts the category in the title of the browser tab, also after a skip link', async () => {
    installDocumentTitle(router);
    const panes = await mountPanes();
    expect(document.title).toBe('Doe nu - Nog te doen - Waggle');
    await router.push('/nog-te-doen/backlog');
    await panes.setProps({ category: BACKLOG });
    expect(document.title).toBe('Backlog - Nog te doen - Waggle');
    await router.push('/nog-te-doen/backlog#page-title');
    await nextTick();
    expect(document.title).toBe('Backlog - Nog te doen - Waggle');
  });

  it('has a new title for each category, so focus can go to it', async () => {
    const panes = await mountPanes();
    const first = panes.get('h1').element;
    await panes.setProps({ category: BACKLOG });
    expect(panes.get('h1').text()).toBe('Backlog');
    expect(panes.get('h1').element).not.toBe(first);
  });

  it('lists each one, with how many cards it has', async () => {
    const panes = await mountPanes({ completedTotal: 120 });
    expect(rows(panes)).toEqual(['Doe nu 2', 'Nieuw 0', 'Backlog 0', 'Bubble up in de toekomst 0', 'Voltooid 120']);
  });

  it('gives no numbers while the cards are loading', async () => {
    const panes = await mountPanes({ cards: undefined });
    expect(rows(panes)).toEqual(['Doe nu', 'Nieuw', 'Backlog', 'Bubble up in de toekomst', 'Voltooid']);
  });

  it.each([
    // The first one is what the menu leads to.
    [DOE_NU, 'Doe nu', '/nog-te-doen'],
    [BACKLOG, 'Backlog', '/nog-te-doen/backlog'],
  ])('marks the one that shows, which names the page', async (category, name, href) => {
    const panes = await mountPanes({ category });
    expect(panes.findAll('nldd-list-item[current]').map((r) => r.attributes('href'))).toEqual([href]);
    expect(panes.get('h1').text()).toBe(name);
    expect(shell(panes)).toMatchObject({ title: name, hiddenPanels: [] });
  });

  it('has the step of the tour at its name, and passes on that it was closed', async () => {
    const panes = await mountPanes({ hintActive: true });
    const hint = panes.getComponent({ name: 'Hint' });
    expect(hint.props()).toMatchObject({ active: true, text: 'Categorieën' });
    expect(hint.find('h1').exists()).toBe(true);
    hint.vm.$emit('close', 'dismissed');
    expect(panes.emitted('hintClose')).toEqual([['dismissed']]);
    await panes.setProps({ hintActive: false });
    expect(hint.props('active')).toBe(false);
  });

  it('opens one on a plain click, and leaves another click to the browser', async () => {
    const panes = await mountPanes();
    const row = panes.get('nldd-list-item[href="/nog-te-doen/voltooid"]');
    await row.trigger('click', { metaKey: true });
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/nog-te-doen');
    await row.trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/nog-te-doen/voltooid');
    await panes.setProps({ category: sectionBySlug(nogTeDoenCardListConfig, 'voltooid') });
    await panes.get('nldd-list-item[href="/nog-te-doen"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/nog-te-doen');
  });

  // Going there would take the page to its top.
  it('stays where it is for the one that shows', async () => {
    const panes = await mountPanes({ category: BACKLOG }, '/nog-te-doen/backlog');
    const push = vi.spyOn(router, 'push');
    await panes.get('nldd-list-item[href="/nog-te-doen/backlog"]').trigger('click');
    expect(push).not.toHaveBeenCalled();
  });

  it('can be hidden, and is brought back from the page', async () => {
    const panes = await mountPanes({ category: BACKLOG });
    expect(buttonsIn(panes)).toEqual(['categories']);
    hidePanel('categories', true);
    await nextTick();
    expect(panel(panes).exists()).toBe(false);
    expect(shell(panes).hiddenPanels).toEqual(['categories']);
  });

  it('has the button of a hidden menu before its own', async () => {
    hidePanel('menu', true);
    const panes = await mountPanes();
    expect(buttonsIn(panes)).toEqual(['menu', 'categories']);
    expect(shell(panes).hiddenPanels).toEqual([]);
    hidePanel('categories', true);
    await nextTick();
    expect(shell(panes).hiddenPanels).toEqual(['menu', 'categories']);
  });

  describe('with a message open', () => {
    const WIDE = 248 + 1 + 320 + 1 + 480;
    const open = (props: Record<string, unknown> = {}) =>
      mountPanes({ openId: 'a', ...props }, '/nog-te-doen/doe-nu/a');

    it('shows that, with the other messages of the category beside it', async () => {
      const panes = await open();
      await measure(WIDE);
      expect(panes.findComponent({ name: 'PageShell' }).exists()).toBe(false);
      expect(panel(panes).exists()).toBe(true);
      expect(messages(panes).findAll('nldd-list-item').map((row) => row.attributes('href')))
        .toEqual(['/nog-te-doen/doe-nu/a', '/nog-te-doen/doe-nu/b']);
      expect(messages(panes).findAll('nldd-list-item[current]')).toHaveLength(1);
      expect(cardPage(panes).props()).toMatchObject({
        cardId: 'a', parent: { text: 'Doe nu', to: { name: 'nog-te-doen' } }, previous: undefined, next: 'b',
      });
    });

    it('gives up the categories first, and then the messages', async () => {
      const panes = await open();
      await measure(WIDE - 1);
      expect([panel(panes).exists(), messages(panes).exists()]).toEqual([false, true]);
      await measure(320 + 1 + 480 - 1);
      expect([panel(panes).exists(), messages(panes).exists()]).toEqual([false, false]);
    });

    it('goes to another one in its place, so that back leads to the list', async () => {
      const panes = await open();
      const replace = vi.spyOn(router, 'replace');
      cardPage(panes).vm.$emit('step', 'b');
      await flushPromises();
      expect(replace).toHaveBeenCalledOnce();
      expect(router.currentRoute.value.path).toBe('/nog-te-doen/doe-nu/b');
      await panes.setProps({ openId: 'b' });
      expect(cardPage(panes).props()).toMatchObject({ cardId: 'b', previous: 'a', next: undefined });
    });

    it('goes through what the list is narrowed down to', async () => {
      const panes = await open({ query: 'bericht a' });
      expect(messages(panes).findAll('nldd-list-item')).toHaveLength(1);
      expect(cardPage(panes).props('next')).toBeUndefined();
    });

    it('has none before or after one that is not in the category', async () => {
      const panes = await open({ openId: 'weg' });
      expect(cardPage(panes).props()).toMatchObject({ previous: undefined, next: undefined });
    });

    it('leads back to the list from its category', async () => {
      const panes = await open();
      await measure(WIDE);
      await panel(panes).get('nldd-list-item[href="/nog-te-doen"]').trigger('click');
      await flushPromises();
      expect(router.currentRoute.value.path).toBe('/nog-te-doen');
    });

    const places = (panes: Panes) => ({
      list: messages(panes).exists() && messages(panes).findAll('[data-panel-button]').map((b) => b.attributes('text')),
      page: [cardPage(panes).props('isBesideList'), cardPage(panes).props('sheetPanel')],
    });

    it('has the way to the categories at the list, or at the message without one', async () => {
      const panes = await open();
      await measure(WIDE);
      expect(places(panes)).toEqual({ list: ['Berichten verbergen'], page: [true, undefined] });
      await measure(WIDE - 1);
      expect(places(panes)).toEqual({ list: ['Categorieën tonen', 'Berichten verbergen'], page: [true, undefined] });
      hidePanel('messages', true);
      await nextTick();
      expect(places(panes)).toEqual({ list: false, page: [false, 'categories'] });
      hidePanel('messages', false);
      setSideBySide(false);
      await nextTick();
      expect(places(panes)).toEqual({ list: false, page: [false, 'categories'] });
    });

    it('opens the categories over the page from the list, where they have no room', async () => {
      const panes = await open();
      await measure(WIDE - 1);
      await messages(panes).get('[data-panel-button="categories"]').trigger('click');
      expect([isSheetOpen.value, sheetPanel.value]).toEqual([true, 'categories']);
    });

    it('leads back to the list from its category over the page', async () => {
      setSideBySide(false);
      mount(TestSheet, { global: { plugins: [router] } });
      await open();
      openSheet('categories');
      await flushPromises();
      await click(step().querySelector('nldd-list-item[href="/nog-te-doen"]')!);
      expect(isSheetOpen.value).toBe(false);
      expect(router.currentRoute.value.path).toBe('/nog-te-doen/doe-nu/a');
      onSheetClosed();
      await flushPromises();
      expect(router.currentRoute.value.path).toBe('/nog-te-doen');
    });

    // The sender of the message stays out of the history of the browser.
    it('leaves the title of the browser tab to the address', async () => {
      installDocumentTitle(router);
      await open();
      await nextTick();
      expect(document.title).toBe('Bericht - Nog te doen - Waggle');
    });

    it('passes on the tour', async () => {
      const panes = await open({ tourStep: 5 });
      expect(cardPage(panes).props('tourStep')).toBe(5);
      cardPage(panes).vm.$emit('tourClose', 'dismissed');
      expect(panes.emitted('tourClose')).toEqual([['dismissed']]);
    });
  });

  describe('without room beside the page', () => {
    async function openOver(props?: Record<string, unknown>) {
      mount(TestSheet, { global: { plugins: [router] } });
      const panes = await mountPanes(props);
      await measure(BOTH - 1);
      openSheet('categories');
      await flushPromises();
      return panes;
    }

    it('leaves it to the button of the page', async () => {
      const panes = await mountPanes({ category: BACKLOG });
      await measure(BOTH);
      expect(panel(panes).exists()).toBe(true);
      expect(shell(panes).sheetPanel).toBeUndefined();
      await measure(BOTH - 1);
      expect(panel(panes).exists()).toBe(false);
      expect(shell(panes)).toMatchObject({ hiddenPanels: [], sheetPanel: 'categories' });
    });

    it('comes over the page, and goes for the one that is picked', async () => {
      await openOver();
      expect(step().querySelectorAll('nldd-list-item')).toHaveLength(5);
      expect(step().querySelector('nldd-top-title-bar')!.hasAttribute('back-text')).toBe(false);
      await click(step().querySelector('nldd-list-item[href="/nog-te-doen/backlog"]')!);
      expect(isSheetOpen.value).toBe(false);
      expect(router.currentRoute.value.path).toBe('/nog-te-doen/backlog');
    });

    it('leads back to the menu where that is not beside the page', async () => {
      setSideBySide(false);
      await openOver();
      expect(step().querySelector('nldd-top-title-bar')!.getAttribute('back-text')).toBe('Menu');
      await stepBack();
      expect(sheetPanel.value).toBe('menu');
      expect(isSheetOpen.value).toBe(true);
      expect(sheet().querySelector('nldd-list-item')).toBeNull();
    });

    it('closes once there is room for it beside the page', async () => {
      const panes = await openOver();
      await measure(BOTH);
      expect(isSheetOpen.value).toBe(false);
      expect(panel(panes).exists()).toBe(true);
    });
  });
});

describe('sectionBySlug', () => {
  it('finds a section by what the address says, and the first one for anything else', () => {
    expect(sectionBySlug(readingListCardListConfig, 'gelezen').label).toBe('Gelezen');
    expect(sectionBySlug(nogTeDoenCardListConfig, 'weg').label).toBe('Doe nu');
    expect(sectionBySlug(nogTeDoenCardListConfig, '').label).toBe('Doe nu');
    expect(sectionBySlug(nogTeDoenCardListConfig, undefined).label).toBe('Doe nu');
  });

  it.each([nogTeDoenCardListConfig, readingListCardListConfig])('has one section for each', (config) => {
    const slugs = config.sections.map((s) => s.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });
});
