import { mount, RouterLinkStub } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, ref, type Ref } from 'vue';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('vue-router', async () => {
  const actual = await vi.importActual<typeof import('vue-router')>('vue-router');
  return {
    ...actual,
    useRouter: () => ({ push }),
  };
});

const { logoutMutate, openSearch, openComposer, openShortcutHelp } = vi.hoisted(() => ({
  logoutMutate: vi.fn(),
  openSearch: vi.fn(),
  openComposer: vi.fn(),
  openShortcutHelp: vi.fn(),
}));

vi.mock('../../api/hooks', () => ({
  useLogout: () => ({ mutate: logoutMutate }),
}));

vi.mock('../../stores/searchOverlay', () => ({
  useSearchOverlay: () => ({ open: openSearch, isOpen: ref(false) }),
}));

vi.mock('../../stores/composer', () => ({
  useComposer: () => ({ open: openComposer }),
}));

vi.mock('../../stores/shortcutHelp', () => ({
  useShortcutHelp: () => ({ open: openShortcutHelp }),
}));

const sendProblems = ref(0);
vi.mock('../../composables/useStatusSummary', () => ({
  useStatusSummary: (opened: Ref<boolean>) => computed(() => (opened.value ? '🌴 Vakantie' : undefined)),
}));
vi.mock('../../composables/useSendProblems', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../composables/useSendProblems')>()),
  useSendProblems: () => ({ count: sendProblems }),
}));

import TopNav from './TopNav.vue';

function mountTopNav(props: { showSearch?: boolean } = {}) {
  return mount(TopNav, {
    props,
    global: { stubs: { DevUserSwitcher: true, RouterLink: RouterLinkStub } },
  });
}

describe('TopNav header', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendProblems.value = 0;
  });

  it('renders the wordmark as a home link named after the visible text', () => {
    const wrapper = mountTopNav();
    const brand = wrapper.findComponent(RouterLinkStub);
    expect(brand.props('to')).toBe('/');
    expect(brand.attributes('aria-label')).toBe('Waggle, naar Postvak');
  });

  it('renders a labeled Menu button without a disclosure chevron', () => {
    const wrapper = mountTopNav();
    const button = wrapper.find('nldd-button');
    expect(button.attributes('text')).toBe('Menu');
    expect(button.attributes('start-icon')).toBe('menu');
    // No frame or surface: the button is part of the page header.
    expect(button.attributes('appearance')).toBe('neutral-transparent');
    // No chevron: the expandable attribute must be absent entirely.
    expect(button.attributes('expandable')).toBeUndefined();
  });

  it('slots the menu into the button popup with a group label for the overviews', () => {
    const wrapper = mountTopNav({ showSearch: true });
    const menu = wrapper.find('nldd-menu');
    expect(menu.attributes('slot')).toBe('popup');
    // bottom-end: the dropdown hangs off the button's right edge, so it
    // unfolds inward instead of off the screen.
    expect(menu.attributes('placement')).toBe('bottom-end');
    const group = wrapper.find('nldd-menu-group');
    expect(group.attributes('text')).toBe('Overzichten');
    expect(group.findAll('nldd-menu-item').length).toBe(4);
    expect(wrapper.find('nldd-menu-item[value="search"]').exists()).toBe(true);
  });

  it('omits the search item when showSearch is false', () => {
    const wrapper = mountTopNav({ showSearch: false });
    expect(wrapper.find('nldd-menu-item[value="search"]').exists()).toBe(false);
  });

  it('routes a plain click on a nav item through the SPA router', () => {
    const wrapper = mountTopNav();
    const item = wrapper.find('nldd-menu-item[value="leeslijst"]');
    expect(item.attributes('href')).toBe('/leeslijst');
    // Dispatch on the item itself: it carries the listener (events do not
    // reliably bubble through an nldd-* ancestor in happy-dom).
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    item.element.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(push).toHaveBeenCalledWith('/leeslijst');
  });

  it('offers the channels first under Overzichten', () => {
    const wrapper = mountTopNav();
    const [channels] = wrapper.findAll('nldd-menu-group[text="Overzichten"] > *');
    expect(channels.attributes('text')).toBe('Kanalen');
    expect(channels.attributes('icon')).toBe('message-rectangle-text');

    channels.element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(push).toHaveBeenCalledWith('/kanalen');
  });

  it('leaves a cmd/ctrl-click to the native link (new tab)', () => {
    const wrapper = mountTopNav();
    const item = wrapper.find('nldd-menu-item[value="leeslijst"]');
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    item.element.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });
});

describe('TopNav status', () => {
  it('names the status on its item once the menu has been open', async () => {
    const wrapper = mountTopNav();
    const item = wrapper.find('nldd-menu-item[value="status"]');
    expect(item.attributes('details')).toBeUndefined();
    const toggle = Object.assign(new Event('toggle'), { newState: 'open' });
    wrapper.find('nldd-menu').element.dispatchEvent(toggle);
    await wrapper.vm.$nextTick();
    expect(item.attributes('details')).toBe('🌴 Vakantie');
  });
});

describe('TopNav menu actions', () => {
  beforeEach(() => vi.clearAllMocks());

  /** The select event bubbles from the item to the listener on nldd-menu; the
   *  handler reads e.target to tell the items apart. */
  function selectItem(value: string) {
    const wrapper = mountTopNav({ showSearch: true });
    wrapper
      .find(`nldd-menu-item[value="${value}"]`)
      .element.dispatchEvent(new CustomEvent('select', { bubbles: true }));
  }

  it('opens the composer', () => {
    selectItem('compose');
    expect(openComposer).toHaveBeenCalledOnce();
  });

  it('opens the search overlay', () => {
    selectItem('search');
    expect(openSearch).toHaveBeenCalledOnce();
  });

  it('opens the shortcut help', () => {
    selectItem('sneltoetsen');
    expect(openShortcutHelp).toHaveBeenCalledOnce();
  });

  it('logs out', () => {
    selectItem('logout');
    expect(logoutMutate).toHaveBeenCalledOnce();
  });

  it('names no keys on its items, which would show them inline', () => {
    const wrapper = mountTopNav({ showSearch: true });
    expect(wrapper.findAll('nldd-menu-item[shortcut]')).toHaveLength(0);
  });

  it('leaves a nav item to its link handler', () => {
    selectItem('leeslijst');
    expect(openComposer).not.toHaveBeenCalled();
    expect(openSearch).not.toHaveBeenCalled();
    expect(openShortcutHelp).not.toHaveBeenCalled();
    expect(logoutMutate).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });
});

describe('TopNav send problems', () => {
  beforeEach(() => {
    sendProblems.value = 0;
  });

  it('leaves the outbox item plain while everything went out', () => {
    const wrapper = mountTopNav();
    expect(wrapper.find('nldd-menu-item[value="uitgaande-post"]').attributes('details')).toBeUndefined();
  });

  it('counts unsent messages on the outbox item', () => {
    sendProblems.value = 2;
    const wrapper = mountTopNav();
    expect(wrapper.get('nldd-menu-item[value="uitgaande-post"]').attributes('details')).toBe(
      '2 niet verzonden',
    );
  });
});
