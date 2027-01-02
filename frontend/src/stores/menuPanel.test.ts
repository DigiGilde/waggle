import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hidePanel } from './hiddenPanels';
import { menuBesidePage, menuHidden, setSideBySide, widthBesideMenu } from './menuPanel';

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
});
