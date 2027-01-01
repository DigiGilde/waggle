import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';

vi.mock('../PageShell.vue', () => ({
  default: {
    name: 'PageShell',
    props: ['title', 'hiddenPanels', 'sheetPanel'],
    emits: ['openSheet'],
    template: '<div slot="main"><slot name="toolbar" /><slot /></div>',
  },
}));

import { installDocumentTitle } from '../../lib/documentTitle';
import { hidePanel, PANEL_NAME, type PanelId } from '../../stores/hiddenPanels';
import { hasBottomBar, openPagePanel, setSideBySide } from '../../stores/menuPanel';
import type { Card } from '../../types/api';
import { nogTeDoenCardListConfig, readingListCardListConfig, sectionBySlug } from './cardListConfig';
import CategoryPanes from './CategoryPanes.vue';

const MENU = 249;
const BOTH = 248 + 1 + 721;

const doeNu = { started_at: '2026-01-01T00:00:00Z', completed_at: null, bubble_up_at: null, is_bubbled: false, position: 1 };
const CARDS = [{ ...doeNu, id: 'a' }, { ...doeNu, id: 'b' }] as Card[];
const DOE_NU = sectionBySlug(nogTeDoenCardListConfig, '');
const BACKLOG = sectionBySlug(nogTeDoenCardListConfig, 'backlog');

let router: Router;
let measure: (width: number) => Promise<void>;

async function mountPanes(props: Record<string, unknown> = {}, path = '/nog-te-doen') {
  await router.push(path);
  return mount(CategoryPanes, {
    props: { title: 'Nog te doen', config: nogTeDoenCardListConfig, category: DOE_NU, cards: CARDS, ...props },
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
const buttonsIn = (panes: Panes) =>
  panel(panes).findAll('[data-panel-button]').map((b) => b.attributes('data-panel-button'));

enableAutoUnmount(afterEach);

describe('CategoryPanes', () => {
  beforeEach(() => {
    for (const id of Object.keys(PANEL_NAME) as PanelId[]) hidePanel(id, false);
    setSideBySide(true);
    hasBottomBar.value = false;
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/nog-te-doen/:category?', name: 'nog-te-doen', component: { template: '<i />' }, meta: { title: 'Nog te doen' } },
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

  it('has the button of a hidden menu where the menu was', async () => {
    hidePanel('menu', true);
    const panes = await mountPanes();
    expect(buttonsIn(panes)).toEqual(['menu', 'categories']);
    expect(shell(panes).hiddenPanels).toEqual([]);
    hidePanel('categories', true);
    await nextTick();
    expect(shell(panes).hiddenPanels).toEqual(['menu', 'categories']);
  });

  describe('without room beside the page', () => {
    const sheet = () => document.querySelector('body > nldd-sheet');

    it('comes over it', async () => {
      const panes = await mountPanes({ category: BACKLOG });
      await measure(BOTH);
      expect(panel(panes).exists()).toBe(true);
      expect(sheet()).toBeNull();
      await measure(BOTH - 1);
      expect(panel(panes).exists()).toBe(false);
      expect(shell(panes)).toMatchObject({ hiddenPanels: [], sheetPanel: 'categories' });

      panes.getComponent({ name: 'PageShell' }).vm.$emit('openSheet');
      await flushPromises();
      expect(sheet()!.hasAttribute('open')).toBe(true);
      expect(sheet()!.querySelectorAll('nldd-list-item')).toHaveLength(5);
    });

    it('goes before the page changes', async () => {
      const panes = await mountPanes();
      await measure(BOTH - 1);
      panes.getComponent({ name: 'PageShell' }).vm.$emit('openSheet');
      await flushPromises();
      sheet()!.querySelector('nldd-list-item[href="/nog-te-doen/backlog"]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await flushPromises();
      expect(sheet()!.hasAttribute('open')).toBe(false);
      expect(router.currentRoute.value.path).toBe('/nog-te-doen/backlog');
    });

    it.each([
      ['/nog-te-doen', undefined],
      // It is not in the bar.
      ['/leeslijst', 'categories'],
    ])('is opened by the bar at the bottom of a phone, where that has the page (%s)', async (path, button) => {
      hasBottomBar.value = true;
      const panes = await mountPanes({}, path);
      expect(openPagePanel.value).toBeUndefined();
      await measure(390);
      expect(shell(panes).sheetPanel).toBe(button);
      openPagePanel.value!();
      await flushPromises();
      expect(sheet()!.hasAttribute('open')).toBe(true);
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
