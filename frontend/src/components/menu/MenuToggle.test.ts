import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { hideMenu, menuHidden, setSideBySide } from '../../stores/menuPanel';
import MenuToggle from './MenuToggle.vue';

/** One in the menu and one in the page, of which one shows, as in MenuPanel and PageShell. */
function mountBoth() {
  return mount({
    components: { MenuToggle },
    setup: () => ({ menuHidden }),
    template: '<div><nav><MenuToggle v-if="!menuHidden" /></nav><main><MenuToggle v-if="menuHidden" /></main></div>',
  }, { attachTo: document.body });
}

enableAutoUnmount(afterEach);

describe('MenuToggle', () => {
  beforeEach(() => {
    setSideBySide(true);
    hideMenu(false);
  });

  it('hides the menu, and brings it back from the page', async () => {
    const w = mountBoth();
    expect(w.get('nav [data-menu-toggle]').attributes('text')).toBe('Menu verbergen');
    await w.get('[data-menu-toggle]').trigger('click');
    expect(menuHidden.value).toBe(true);
    expect(w.get('main [data-menu-toggle]').attributes('text')).toBe('Menu tonen');
    await w.get('[data-menu-toggle]').trigger('click');
    expect(menuHidden.value).toBe(false);
  });

  it('hands focus to the button that takes over', async () => {
    const w = mountBoth();
    await w.get('[data-menu-toggle]').trigger('click');
    await w.vm.$nextTick();
    expect(document.activeElement).toBe(w.get('main [data-menu-toggle]').element);
  });
});
