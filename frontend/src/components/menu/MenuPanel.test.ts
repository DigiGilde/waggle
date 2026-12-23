import { enableAutoUnmount, mount, RouterLinkStub } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, reactive, ref, type Ref } from 'vue';

const { push, logoutMutate, openComposer, openShortcutHelp } = vi.hoisted(() => ({
  push: vi.fn(),
  logoutMutate: vi.fn(),
  openComposer: vi.fn(),
  openShortcutHelp: vi.fn(),
}));
const route = reactive<{ name: string; meta: { parent?: string } }>({ name: 'postvak', meta: {} });
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push, resolve: ({ name }: { name: string }) => ({ href: `/${name}` }) }),
}));
const accounts = ref<{ accounts: { provider: string; connected: boolean }[] }>();
vi.mock('../../api/hooks', () => ({
  useAccounts: () => ({ data: accounts }),
  useLogout: () => ({ mutate: logoutMutate }),
}));
vi.mock('../../stores/composer', () => ({ useComposer: () => ({ open: openComposer }) }));
vi.mock('../../stores/shortcutHelp', () => ({ useShortcutHelp: () => ({ open: openShortcutHelp }) }));
const sendProblems = ref(0);
vi.mock('../../composables/useSendProblems', () => ({ useSendProblems: () => ({ count: sendProblems }) }));
vi.mock('../../composables/useStatusSummary', () => ({
  useStatusSummary: (inView: Ref<boolean>) => computed(() => (inView.value ? '🌴 Vakantie' : undefined)),
}));

import { hidePanel } from '../../stores/hiddenPanels';
import { setSideBySide } from '../../stores/menuPanel';
import { isSheetOpen, onSheetClosed, openSheet, sheetPanel } from '../../stores/panelSheet';
import MenuPanel from './MenuPanel.vue';

function mountPanel(props: { inSheet?: boolean } = {}) {
  return mount(MenuPanel, { props, global: { stubs: { RouterLink: RouterLinkStub } } });
}

type Panel = ReturnType<typeof mountPanel>;

function itemOf(panel: Panel, text: string) {
  return panel.findAll('nldd-list-item').find((item) => item.get('nldd-text-cell').attributes('text') === text)!;
}

const detailsOf = (panel: Panel, text: string) =>
  itemOf(panel, text).get('nldd-text-cell').attributes('supporting-text');
const statusIn = (panel: Panel) => itemOf(panel, 'Status').find('p');

/** On the item itself: it carries the listener. */
function click(panel: Panel, text: string, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
  itemOf(panel, text).element.dispatchEvent(event);
  return event;
}

enableAutoUnmount(afterEach);

describe('MenuPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(route, { name: 'postvak', meta: {} });
    sendProblems.value = 0;
    accounts.value = undefined;
    setSideBySide(true);
    hidePanel('menu', false);
  });

  it('is the panel beside the page', () => {
    const page = mountPanel().get('nldd-page');
    expect(page.attributes('slot')).toBe('primary-sidebar');
    expect(page.attributes('accessible-label')).toBe('Menu');
    expect(page.attributes('landmarks')).toBe('auto');
  });

  it('renders the wordmark as a home link named after the visible text', () => {
    const brand = mountPanel().findComponent(RouterLinkStub);
    expect(brand.props('to')).toBe('/');
    expect(brand.attributes('aria-label')).toBe('Waggle, naar Postvak');
  });

  it('lists every page, the overviews under a heading', () => {
    const panel = mountPanel();
    const lists = panel.findAll('nldd-list').map((list) => ({
      label: list.attributes('accessible-label'),
      items: list.findAll('nldd-text-cell[text]').map((cell) => cell.attributes('text')),
    }));
    expect(lists).toEqual([
      { label: 'Menu', items: ['Zoeken', 'Postvak', 'Nog te doen', 'Meelezen', 'Leeslijst'] },
      { label: 'Overzichten', items: ['Kanalen', 'Concepten', 'Uitgaande post', 'Notities'] },
      {
        label: 'Instellingen en uitleg',
        items: ['Status', 'Instellingen', 'Sneltoetsen', 'Nieuw in Waggle', 'Voorwaarden', 'Uitloggen'],
      },
    ]);
    expect(panel.findAll('h2').map((h) => h.text())).toEqual(['Overzichten']);
  });

  it.each([['postvak', 'Postvak'], ['search', 'Zoeken'], ['channels', 'Kanalen'], ['channel-team', 'Kanalen'], ['channel', 'Kanalen']])(
    'marks where the reader is (%s)',
    (name, text) => {
      route.name = name;
      const current = mountPanel().findAll('nldd-list-item[current]');
      expect(current.map((item) => item.get('nldd-text-cell').attributes('text'))).toEqual([text]);
    },
  );

  it('opens a page without leaving the app', () => {
    const panel = mountPanel();
    expect(itemOf(panel, 'Leeslijst').attributes('href')).toBe('/reading-list');
    expect(click(panel, 'Leeslijst').defaultPrevented).toBe(true);
    expect(push).toHaveBeenCalledExactlyOnceWith({ name: 'reading-list' });
  });

  it.each([{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])(
    'leaves a click that asks for a new tab to the link (%o)',
    (init) => {
      expect(click(mountPanel(), 'Leeslijst', init).defaultPrevented).toBe(false);
      expect(push).not.toHaveBeenCalled();
    },
  );

  it('starts a message', async () => {
    await mountPanel().get('[data-testid="menu-compose"]').trigger('click');
    expect(openComposer).toHaveBeenCalledOnce();
  });

  it.each([['Sneltoetsen', openShortcutHelp], ['Uitloggen', logoutMutate]])('has a button for %s', (text, action) => {
    const panel = mountPanel();
    expect(itemOf(panel, text).attributes('href')).toBeUndefined();
    expect(itemOf(panel, text).attributes('button')).toBeDefined();
    click(panel, text);
    expect(action).toHaveBeenCalledOnce();
    expect(push).not.toHaveBeenCalled();
  });

  it('counts the messages that did not go out', () => {
    expect(detailsOf(mountPanel(), 'Uitgaande post')).toBeUndefined();
    sendProblems.value = 2;
    expect(detailsOf(mountPanel(), 'Uitgaande post')).toBe('2 niet verzonden');
  });

  it('asks for the status only while it is in view', async () => {
    const panel = mountPanel();
    expect(statusIn(panel).text()).toBe('🌴 Vakantie');
    hidePanel('menu', true);
    await panel.vm.$nextTick();
    expect(statusIn(panel).exists()).toBe(false);
  });

  it('can be hidden', () => {
    const panel = mountPanel();
    expect(panel.get('[data-panel-button="menu"]').attributes('text')).toBe('Menu verbergen');
    expect(panel.find('nldd-top-title-bar').exists()).toBe(false);
  });

  describe('over the page', () => {
    beforeEach(() => {
      setSideBySide(false);
      openSheet('menu');
    });

    it('can be closed instead, and leaves the name to the page behind it', () => {
      const panel = mountPanel({ inSheet: true });
      expect(panel.get('nldd-page').attributes('slot')).toBeUndefined();
      expect(panel.find('[data-panel-button]').exists()).toBe(false);
      const bar = panel.get('nldd-top-title-bar');
      expect(bar.attributes()).toMatchObject({ text: 'Menu', 'dismiss-text': 'Sluit' });
      expect(panel.findComponent(RouterLinkStub).exists()).toBe(false);
    });

    it('names the status', () => {
      expect(statusIn(mountPanel({ inSheet: true })).text()).toBe('🌴 Vakantie');
    });

    it('closes before it goes to another page', () => {
      click(mountPanel({ inSheet: true }), 'Leeslijst');
      expect(isSheetOpen.value).toBe(false);
      expect(push).toHaveBeenCalledExactlyOnceWith({ name: 'reading-list' });
    });

    it('goes on to the teams, and leaves another click to the browser', () => {
      const panel = mountPanel({ inSheet: true });
      const icons = (text: string) => itemOf(panel, text).findAll('nldd-icon-cell').map((c) => c.attributes('icon'));
      expect(icons('Kanalen')).toContain('chevron-right');
      expect(icons('Leeslijst')).not.toContain('chevron-right');

      expect(click(panel, 'Kanalen', { metaKey: true }).defaultPrevented).toBe(false);
      expect(sheetPanel.value).toBe('menu');
      expect(click(panel, 'Kanalen').defaultPrevented).toBe(true);
      expect(sheetPanel.value).toBe('teams');
      expect(isSheetOpen.value).toBe(true);
      expect(push).not.toHaveBeenCalled();
    });

    it('goes to the page of Kanalen without a server, which tells how to add one', () => {
      accounts.value = { accounts: [{ provider: 'mattermost', connected: false }] };
      const panel = mountPanel({ inSheet: true });
      click(panel, 'Kanalen');
      expect(isSheetOpen.value).toBe(false);
      expect(push).toHaveBeenCalledExactlyOnceWith({ name: 'channels' });

      accounts.value = { accounts: [{ provider: 'mattermost', connected: true }] };
      openSheet('menu');
      click(mountPanel({ inSheet: true }), 'Kanalen');
      expect(sheetPanel.value).toBe('teams');
    });

    it('leaves what opens a window to the sheet', async () => {
      const panel = mountPanel({ inSheet: true });
      click(panel, 'Sneltoetsen');
      expect(isSheetOpen.value).toBe(false);
      expect(openShortcutHelp).not.toHaveBeenCalled();
      onSheetClosed();
      expect(openShortcutHelp).toHaveBeenCalledOnce();

      await panel.get('[data-testid="menu-compose"]').trigger('click');
      expect(openComposer).not.toHaveBeenCalled();
      onSheetClosed();
      expect(openComposer).toHaveBeenCalledOnce();
    });
  });
});
