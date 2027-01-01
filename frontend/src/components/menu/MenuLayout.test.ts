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
    emits: ['act'],
    template: '<div :slot="inSheet ? undefined : \'primary-sidebar\'"><a href="/x">Menu</a></div>',
  },
}));
vi.mock('./BottomBar.vue', () => ({ default: { name: 'BottomBar', template: '<nav />' } }));
vi.mock('./DevUserSwitcher.vue', () => ({ default: { name: 'DevUserSwitcher', template: '<i />' } }));

import { hidePanel } from '../../stores/hiddenPanels';
import { hasBottomBar, isMenuSheetOpen, menuBesidePage } from '../../stores/menuPanel';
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
    hasBottomBar.value = false;
    isMenuSheetOpen.value = false;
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

  it('has the menu over the page once there is no room for both', async () => {
    const layout = mountLayout();
    const sheet = () => document.querySelector('body > nldd-sheet');
    expect(sheet()).toBeNull();

    fits.value = false;
    await nextTick();
    expect(layout.find('[slot="primary-sidebar"]').exists()).toBe(false);
    expect(sheet()?.getAttribute('accessible-label')).toBe('Menu');
    expect(sheet()?.textContent).toBe('');
    isMenuSheetOpen.value = true;
    await nextTick();
    expect(sheet()?.textContent).toBe('Menu');

    fits.value = true;
    await nextTick();
    expect(sheet()).toBeNull();
    expect(isMenuSheetOpen.value).toBe(false);
    expect(document.body.style.overflow).toBe('');
  });

  // A window opened over the sheet would give focus back to something in it.
  it('waits until the menu is gone to do what was picked in it, and does it once', async () => {
    fits.value = false;
    const layout = mountLayout();
    isMenuSheetOpen.value = true;
    await nextTick();
    const action = vi.fn();
    layout.getComponent({ name: 'MenuPanel' }).vm.$emit('act', action);
    await nextTick();
    expect(isMenuSheetOpen.value).toBe(false);
    expect(action).not.toHaveBeenCalled();

    const sheet = document.querySelector('body > nldd-sheet')!;
    sheet.dispatchEvent(new CustomEvent('close'));
    sheet.dispatchEvent(new CustomEvent('close'));
    await nextTick();
    await nextTick();
    expect(action).toHaveBeenCalledOnce();
  });

  it('has a bar at the bottom of a phone', async () => {
    const layout = mountLayout();
    expect(layout.find('[slot="toolbar-sm"]').exists()).toBe(false);
    hasBottomBar.value = true;
    await nextTick();
    expect(layout.find('nldd-bar-split-view > nav[slot="toolbar-sm"]').exists()).toBe(true);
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
