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

import { hideMenu, setSideBySide } from '../stores/menuPanel';
import WaggleBrand from './menu/WaggleBrand.vue';
import PageShell from './PageShell.vue';

function mountShell(options: { parent?: { text: string; to: { name: string } }; toolbar?: string } = {}) {
  return mount(PageShell, {
    props: { title: 'Notities', parent: options.parent },
    slots: {
      default: '<h1 id="page-title">Notities</h1><p class="content">Inhoud</p>',
      ...(options.toolbar && { toolbar: options.toolbar }),
    },
    attachTo: document.body,
    global: { stubs: { RouterLink: RouterLinkStub } },
  });
}

describe('PageShell', () => {
  beforeEach(() => {
    stepUp.mockReset();
    hideMenu(false);
    setSideBySide(true);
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
  it('goes back to the menu, which a wide screen shows beside it', () => {
    const bar = mountShell().get('nldd-top-title-bar');
    expect(bar.attributes('back-text')).toBe('Menu');
    // NLDD then hides the button while the menu is in view.
    expect(bar.attributes('back-in-pane')).toBeUndefined();
    bar.element.dispatchEvent(new CustomEvent('back'));
    expect(stepUp).toHaveBeenCalledExactlyOnceWith({ name: 'menu' });
  });

  it('goes back to the page it was opened from, on every screen', () => {
    const bar = mountShell({ parent: { text: 'Kanalen', to: { name: 'channels' } } }).get('nldd-top-title-bar');
    expect(bar.attributes('back-text')).toBe('Kanalen');
    expect(bar.attributes('back-in-pane')).toBeDefined();
    bar.element.dispatchEvent(new CustomEvent('back'));
    expect(stepUp).toHaveBeenCalledExactlyOnceWith({ name: 'channels' });
  });

  it('offers the menu again while that is hidden', async () => {
    const w = mountShell();
    expect(w.find('[data-menu-toggle]').exists()).toBe(false);
    hideMenu(true);
    await w.vm.$nextTick();
    expect(w.get('[slot="header"] [data-menu-toggle]').attributes('text')).toBe('Menu tonen');
  });

  it('starts with the name of the app while the menu, which has it, is hidden', async () => {
    const w = mountShell();
    expect(w.findComponent(WaggleBrand).exists()).toBe(false);
    hideMenu(true);
    await w.vm.$nextTick();
    expect(w.get('[slot="header"] > :first-child').findComponent(WaggleBrand).exists()).toBe(true);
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
