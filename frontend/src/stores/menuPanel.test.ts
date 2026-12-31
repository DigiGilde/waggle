import { beforeEach, describe, expect, it } from 'vitest';

import { hidePanel } from './hiddenPanels';
import { menuBesidePage, menuHidden, setSideBySide } from './menuPanel';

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
});
