import { mount } from '@vue/test-utils';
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
    expect(w.find('[role="dialog"]').exists()).toBe(false);
  });

  it('lists the shortcuts when open', () => {
    useShortcutHelp().open();
    const w = mount(ShortcutHelp, { attachTo: document.body });
    expect(w.find('[role="dialog"]').exists()).toBe(true);
    expect(w.text()).toContain('Sneltoetsen');
    expect(w.text()).toContain('Nieuw bericht opstellen');
    expect(w.text()).toContain('Zoeken');
    w.unmount();
  });

  it('closes when the backdrop is clicked', async () => {
    useShortcutHelp().open();
    const w = mount(ShortcutHelp, { attachTo: document.body });
    await w.get('[data-testid="modal-backdrop"]').trigger('click');
    expect(useShortcutHelp().isOpen.value).toBe(false);
    w.unmount();
  });
});
