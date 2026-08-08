import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import ShortcutHelp from './ShortcutHelp.vue';
import { useShortcutHelp } from '../stores/shortcutHelp';

beforeEach(() => useShortcutHelp().close());
afterEach(() => {
  useShortcutHelp().close();
  document.body.replaceChildren();
});

describe('ShortcutHelp', () => {
  it('renders nothing while closed', () => {
    const w = mount(ShortcutHelp, { attachTo: document.body });
    expect(w.find('nldd-window').exists()).toBe(false);
  });

  it('lists the shortcuts when open', () => {
    useShortcutHelp().open();
    const w = mount(ShortcutHelp, { attachTo: document.body });
    expect(w.find('nldd-window').exists()).toBe(true);
    expect(w.text()).toContain('Sneltoetsen');
    expect(w.text()).toContain('Nieuw bericht opstellen');
    expect(w.text()).toContain('Zoeken');
    w.unmount();
  });

  // Escape and the backdrop click are nldd-window's; both reach Modal as the
  // window's `close` event, which is what this asserts on.
  it('closes when the window closes', async () => {
    useShortcutHelp().open();
    const w = mount(ShortcutHelp, { attachTo: document.body });
    // Modal opens the window one microtask after mount (it awaits Lit's
    // updateComplete), and hide() no-ops on a window that is not open yet.
    await flushPromises();
    (w.get('nldd-window').element as HTMLElement & { hide: () => void }).hide();
    await w.vm.$nextTick();
    expect(useShortcutHelp().isOpen.value).toBe(false);
    w.unmount();
  });
});
