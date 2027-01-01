import { mount, RouterLinkStub } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { stepUp } = vi.hoisted(() => ({ stepUp: vi.fn() }));
vi.mock('../composables/useStepUp', () => ({ useStepUp: () => stepUp }));
vi.mock('./ReleaseNotesBanner.vue', () => ({
  default: { name: 'ReleaseNotesBanner', template: '<div class="release-notes-stub" />' },
}));
vi.mock('./MmStatusBanner.vue', () => ({
  default: { name: 'MmStatusBanner', template: '<div class="mm-status-stub" />' },
}));
vi.mock('./SendProblemsBanner.vue', () => ({
  default: { name: 'SendProblemsBanner', template: '<div class="send-problems-stub" />' },
}));

import { hidePanel, type PanelId } from '../stores/hiddenPanels';
import { hasBottomBar, isMenuSheetOpen, setSideBySide } from '../stores/menuPanel';
import WaggleBrand from './menu/WaggleBrand.vue';
import PageShell from './PageShell.vue';

interface Options {
  parent?: { text: string; to: { name: string } };
  hiddenPanels?: PanelId[];
  sheetPanel?: PanelId;
  toolbar?: string;
}

function mountShell(options: Options = {}) {
  return mount(PageShell, {
    props: {
      title: 'Notities',
      parent: options.parent,
      hiddenPanels: options.hiddenPanels,
      sheetPanel: options.sheetPanel,
    },
    slots: {
      default: '<h1 id="page-title">Notities</h1><p class="content">Inhoud</p>',
      ...(options.toolbar && { toolbar: options.toolbar }),
    },
    attachTo: document.body,
    global: { stubs: { RouterLink: RouterLinkStub } },
  });
}

/** One button for all of them. */
const shownPanels = (w: ReturnType<typeof mountShell>) =>
  w.find('[slot="header"] [data-panel-button]').attributes('data-panel-button')?.split(' ');
const noPanels = (w: ReturnType<typeof mountShell>) => !w.find('[data-panel-button]').exists();

describe('PageShell', () => {
  beforeEach(() => {
    stepUp.mockReset();
    hidePanel('menu', false);
    setSideBySide(true);
    hasBottomBar.value = false;
    isMenuSheetOpen.value = false;
  });
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('is the main page, beside the menu', () => {
    const page = mountShell().get('nldd-page');
    expect(page.attributes('slot')).toBe('main');
    expect(page.attributes('landmarks')).toBe('page');
  });

  it('has a bar that takes over the title of its heading', () => {
    const w = mountShell();
    const bar = w.get('[slot="header"] nldd-top-title-bar');
    expect(bar.attributes('text')).toBe('Notities');
    expect(bar.attributes('collapse-anchor')).toBe(w.get('h1').attributes('id'));
  });

  // Dispatched on the bar itself: it carries the listener.
  it('goes back to the page it was opened from, on every screen', () => {
    const bar = mountShell({ parent: { text: 'Kanalen', to: { name: 'channels' } } }).get('nldd-top-title-bar');
    expect(bar.attributes('back-text')).toBe('Kanalen');
    expect(bar.attributes('back-in-pane')).toBeDefined();
    bar.element.dispatchEvent(new CustomEvent('back'));
    expect(stepUp).toHaveBeenCalledExactlyOnceWith({ name: 'channels' });
    expect(mountShell().get('nldd-top-title-bar').attributes('back-text')).toBeUndefined();
  });

  it('offers the menu again while that is hidden', async () => {
    const w = mountShell();
    expect(noPanels(w)).toBe(true);
    hidePanel('menu', true);
    await w.vm.$nextTick();
    expect(shownPanels(w)).toEqual(['menu']);
  });

  it('offers just the panels it is told, with other panels beside it', () => {
    hidePanel('menu', true);
    expect(noPanels(mountShell({ hiddenPanels: [] }))).toBe(true);
    expect(shownPanels(mountShell({ hiddenPanels: ['menu', 'teams'] }))).toEqual(['menu', 'teams']);
  });

  it('starts with the name of the app while the menu, which has it, is hidden', async () => {
    const w = mountShell();
    expect(w.findComponent(WaggleBrand).exists()).toBe(false);
    hidePanel('menu', true);
    await w.vm.$nextTick();
    expect(w.get('[slot="header"] > :first-child').findComponent(WaggleBrand).exists()).toBe(true);
    expect(mountShell({ hiddenPanels: [] }).findComponent(WaggleBrand).exists()).toBe(false);
    setSideBySide(false);
    expect(mountShell().findComponent(WaggleBrand).exists()).toBe(true);
  });

  it('opens the menu over the page where there is no room beside it', async () => {
    setSideBySide(false);
    await mountShell().get('[data-panel-button="menu"]').trigger('click');
    expect(isMenuSheetOpen.value).toBe(true);
  });

  it('leaves the menu to the bar at the bottom of a phone', () => {
    setSideBySide(false);
    hasBottomBar.value = true;
    expect(noPanels(mountShell())).toBe(true);
  });

  it('opens the panel of the page over it', async () => {
    const w = mountShell({ sheetPanel: 'categories' });
    await w.get('[data-panel-button="categories"]').trigger('click');
    expect(w.emitted('openSheet')).toHaveLength(1);
    expect(isMenuSheetOpen.value).toBe(false);

    setSideBySide(false);
    await w.vm.$nextTick();
    expect(shownPanels(w)).toEqual(['menu', 'categories']);
  });

  it('puts the buttons of a page in the bar', () => {
    const w = mountShell({ toolbar: '<button>Zoeken</button>' });
    expect(w.find('nldd-top-title-bar > [slot="toolbar"] > button').exists()).toBe(true);
    expect(mountShell().find('[slot="toolbar"]').exists()).toBe(false);
  });

  it.each(['mm-status-stub', 'send-problems-stub', 'release-notes-stub'])('puts %s above the page content', (stub) => {
    const page = mountShell().get('nldd-page').element.innerHTML;
    expect(page).toContain(stub);
    expect(page.indexOf(stub)).toBeLessThan(page.indexOf('Inhoud'));
  });
});
