import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

const fits = ref(true);
vi.mock('../../composables/useSideBySide', () => ({ useSideBySide: () => fits }));
vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/' }),
  useRouter: () => ({
    beforeEach: () => () => {},
    afterEach: () => () => {},
    options: { history: { listen: () => () => {} } },
  }),
}));
vi.mock('./MenuPanel.vue', () => ({
  default: {
    name: 'MenuPanel',
    props: { inSheet: Boolean },
    template: '<div :slot="inSheet ? undefined : \'primary-sidebar\'"><a href="/x">Menu</a></div>',
  },
}));
vi.mock('../channel/ChannelPanels.vue', () => ({ default: { name: 'ChannelPanels', template: '<p>Teams en kanalen</p>' } }));
vi.mock('./DevUserSwitcher.vue', () => ({ default: { name: 'DevUserSwitcher', template: '<i />' } }));

import { hidePanel, type PanelId } from '../../stores/hiddenPanels';
import { menuBesidePage } from '../../stores/menuPanel';
import { closeSheet, isSheetOpen, openSheet, showInSheet } from '../../stores/panelSheet';
import MenuLayout from './MenuLayout.vue';

function mountLayout() {
  return mount(MenuLayout, {
    slots: {
      default:
        '<nldd-page slot="main"><div slot="header">Balk</div><h1 id="page-title">Inhoud</h1><p>Meer</p></nldd-page>',
    },
    attachTo: document.body,
  });
}

enableAutoUnmount(afterEach);

describe('MenuLayout', () => {
  beforeEach(() => {
    fits.value = true;
    isSheetOpen.value = false;
    hidePanel('menu', false);
  });

  it('has the page beside the menu', () => {
    const view = mountLayout().get('nldd-navigation-split-view');
    expect(Array.from(view.element.children, (pane) => pane.slot)).toEqual(['primary-sidebar', 'main']);
  });

  it('takes the menu out of the way while it is hidden, and only then', async () => {
    const view = mountLayout().get('nldd-navigation-split-view');
    expect(view.attributes('primary-sidebar-as-sheet')).toBeUndefined();
    hidePanel('menu', true);
    await nextTick();
    expect(view.attributes('primary-sidebar-as-sheet')).toBeDefined();
  });

  const sheet = () => document.querySelector('body > nldd-sheet')!;

  it('leaves the menu to the sheet once there is no room for both', async () => {
    const layout = mountLayout();
    fits.value = false;
    await nextTick();
    expect(layout.find('[slot="primary-sidebar"]').exists()).toBe(false);
    expect(sheet().textContent).toBe('');
    openSheet('menu');
    await nextTick();
    expect(sheet().textContent).toBe('Menu');
  });

  it.each<[PanelId, string, string]>([
    ['menu', 'Menu', 'Menu'],
    ['teams', 'Teams', 'Teams en kanalen'],
    ['channels', 'Kanalen', 'Teams en kanalen'],
    // The page puts that one in.
    ['categories', 'Categorieën', ''],
  ])('has one panel over the page at a time (%s)', async (panel, label, text) => {
    fits.value = false;
    mountLayout();
    openSheet('menu');
    await nextTick();
    await showInSheet(panel);
    expect(sheet().getAttribute('accessible-label')).toBe(label);
    expect(sheet().textContent).toBe(text);
  });

  it('lets go of the sheet at once when the layout changes', async () => {
    fits.value = false;
    mountLayout();
    openSheet('menu');
    await nextTick();
    fits.value = true;
    await nextTick();
    expect(sheet().textContent).toBe('');
    expect(isSheetOpen.value).toBe(false);
    expect(document.body.style.overflow).toBe('');
  });

  // A window opened over the sheet would give focus back to something in it.
  it('waits until the sheet is gone to do what was picked in it, and does it once', async () => {
    fits.value = false;
    mountLayout();
    openSheet('menu');
    await nextTick();
    const action = vi.fn();
    closeSheet(action);
    await nextTick();
    expect(action).not.toHaveBeenCalled();

    sheet().dispatchEvent(new CustomEvent('close'));
    sheet().dispatchEvent(new CustomEvent('close'));
    await nextTick();
    await nextTick();
    expect(action).toHaveBeenCalledOnce();
  });

  it('says whether the menu stands beside the page, for as long as it is there', async () => {
    const layout = mountLayout();
    expect(menuBesidePage.value).toBe(true);
    fits.value = false;
    await nextTick();
    expect(menuBesidePage.value).toBe(false);
    fits.value = true;
    await nextTick();
    layout.unmount();
    expect(menuBesidePage.value).toBe(false);
  });

  // WCAG 2.4.1: the menu repeats on every page.
  it('starts with a way past the menu, to what comes after the bar of the page', async () => {
    const layout = mountLayout();
    const skip = layout.get('nldd-skip-link');
    expect(layout.element.firstElementChild).toBe(skip.element);
    expect(skip.attributes('text')).toBe('Direct naar de inhoud');
    await skip.trigger('click');
    expect(document.activeElement?.textContent).toBe('Inhoud');
  });
});
