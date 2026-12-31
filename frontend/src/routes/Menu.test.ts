import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { replace, back, entry } = vi.hoisted(() => ({
  replace: vi.fn(),
  back: vi.fn(),
  entry: { back: null as string | null },
}));
vi.mock('vue-router', () => ({
  useRouter: () => ({ replace, back, options: { history: { state: entry } } }),
}));

import { setSideBySide } from '../stores/menuPanel';
import Menu from './Menu.vue';

enableAutoUnmount(afterEach);

describe('Menu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    entry.back = null;
    setSideBySide(false);
  });

  it('leaves the screen to the menu', () => {
    const page = mount(Menu).get('nldd-page');
    expect(page.attributes('slot')).toBe('main');
    expect(page.attributes('empty')).toBeDefined();
    expect(replace).not.toHaveBeenCalled();
  });

  it('gives way to the page it was opened from where the menu stands beside one', async () => {
    entry.back = '/leeslijst';
    const w = mount(Menu);
    setSideBySide(true);
    await w.vm.$nextTick();
    expect(back).toHaveBeenCalledOnce();
    expect(replace).not.toHaveBeenCalled();
  });

  it('gives way to the Postvak when it was not opened from a page', async () => {
    const w = mount(Menu);
    setSideBySide(true);
    await w.vm.$nextTick();
    expect(replace).toHaveBeenCalledExactlyOnceWith({ name: 'postvak' });
  });
});
