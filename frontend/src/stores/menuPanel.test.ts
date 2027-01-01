import { beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';

import { hidePanel } from './hiddenPanels';
import {
  menuBesidePage,
  menuHidden,
  offerPagePanel,
  openPagePanel,
  setSideBySide,
  widthBesideMenu,
} from './menuPanel';

describe('menuPanel', () => {
  beforeEach(() => {
    hidePanel('menu', false);
    setSideBySide(true);
  });

  it('shows the menu until it is hidden', () => {
    expect(menuBesidePage.value).toBe(true);
    expect(menuHidden.value).toBe(false);
    hidePanel('teams', true);
    expect(menuHidden.value).toBe(false);
    hidePanel('menu', true);
    expect(menuHidden.value).toBe(true);
  });

  it('hides nothing without room for both, and has it hidden again with room', () => {
    hidePanel('menu', true);
    setSideBySide(false);
    expect(menuHidden.value).toBe(false);
    setSideBySide(true);
    expect(menuHidden.value).toBe(true);
  });

  it('takes its width from the window while it stands beside the page', () => {
    const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1249);
    expect(widthBesideMenu()).toBe(1000);
    hidePanel('menu', true);
    expect(widthBesideMenu()).toBe(1249);
    hidePanel('menu', false);
    setSideBySide(false);
    expect(widthBesideMenu()).toBe(1249);
    width.mockRestore();
  });

  it('has the panel of the page on screen, while that has one', async () => {
    const first = vi.fn();
    const hasPanel = ref(true);
    const page = effectScope();
    page.run(() => offerPagePanel(() => (hasPanel.value ? first : undefined)));
    expect(openPagePanel.value).toBe(first);
    hasPanel.value = false;
    await nextTick();
    expect(openPagePanel.value).toBeUndefined();
    hasPanel.value = true;
    await nextTick();

    // The next page is there before this one goes.
    const second = vi.fn();
    const next = effectScope();
    next.run(() => offerPagePanel(() => second));
    page.stop();
    expect(openPagePanel.value).toBe(second);
    next.stop();
    expect(openPagePanel.value).toBeUndefined();
  });
});
