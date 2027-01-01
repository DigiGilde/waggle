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
import { isPhone, setSideBySide } from '../stores/menuPanel';
import { isSheetOpen, sheetPanel } from '../stores/panelSheet';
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
    isPhone.value = false;
    isSheetOpen.value = false;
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

  it('has the name of the app only where there is no room for the menu, which has it', async () => {
    const w = mountShell();
    const hasBrand = () => w.findComponent(WaggleBrand).exists();
    expect(hasBrand()).toBe(false);
    hidePanel('menu', true);
    await w.vm.$nextTick();
    expect(hasBrand()).toBe(false);
    setSideBySide(false);
    await w.vm.$nextTick();
    expect(w.get('[slot="header"] > :first-child').findComponent(WaggleBrand).exists()).toBe(true);
  });

  it.each([
    ['the menu', undefined, 'menu'],
    ['the panel of the page', 'categories', 'categories'],
  ] as const)('opens %s over it where there is no room beside it', async (_, own, panel) => {
    setSideBySide(false);
    const w = mountShell({ sheetPanel: own });
    expect(shownPanels(w)).toEqual([panel]);
    await w.get('[data-panel-button]').trigger('click');
    expect(isSheetOpen.value).toBe(true);
    expect(sheetPanel.value).toBe(panel);
  });

  it('can have room for the menu and not for the panel of the page', () => {
    expect(shownPanels(mountShell({ sheetPanel: 'categories' }))).toEqual(['categories']);
  });

  it.each([
    [undefined, ['nldd-icon-button']],
    ['<button>Zoeken</button>', ['button', 'nldd-icon-button']],
  ])('has that button at the far end on a phone, past those of the page', (toolbar, buttons) => {
    setSideBySide(false);
    isPhone.value = true;
    const w = mountShell({ toolbar });
    expect(w.findAll('[data-panel-button]')).toHaveLength(1);
    const end = w.get('nldd-top-title-bar > [slot="toolbar"]');
    expect(end.findAll('button, nldd-icon-button').map((b) => b.element.localName)).toEqual(buttons);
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
