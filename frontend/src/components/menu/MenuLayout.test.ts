import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

const fits = ref(true);
vi.mock('../../composables/useSideBySide', () => ({ useSideBySide: () => fits }));
vi.mock('./MenuPanel.vue', () => ({
  default: { name: 'MenuPanel', template: '<div slot="primary-sidebar"><a href="/x">Menu</a></div>' },
}));
vi.mock('./DevUserSwitcher.vue', () => ({ default: { name: 'DevUserSwitcher', template: '<i />' } }));

import { hidePanel } from '../../stores/hiddenPanels';
import { menuBesidePage } from '../../stores/menuPanel';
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
    // On a phone NLDD shows one of the two by itself.
    fits.value = false;
    await nextTick();
    expect(view.attributes('primary-sidebar-as-sheet')).toBeUndefined();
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
