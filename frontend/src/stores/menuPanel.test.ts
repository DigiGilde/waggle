import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The module reads the stored choice once, as it loads. */
async function loadStore() {
  vi.resetModules();
  return import('./menuPanel');
}

describe('menuPanel', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('shows the menu until it is hidden', async () => {
    const { hideMenu, menuBesidePage, menuHidden, setSideBySide } = await loadStore();
    setSideBySide(true);
    expect(menuBesidePage.value).toBe(true);
    expect(menuHidden.value).toBe(false);
    hideMenu(true);
    expect(menuHidden.value).toBe(true);
  });

  it('remembers the choice', async () => {
    (await loadStore()).hideMenu(true);
    let store = await loadStore();
    store.setSideBySide(true);
    expect(store.menuHidden.value).toBe(true);

    store.hideMenu(false);
    store = await loadStore();
    store.setSideBySide(true);
    expect(store.menuHidden.value).toBe(false);
  });

  it('hides nothing without room for both, and has it hidden again with room', async () => {
    const { hideMenu, menuHidden, setSideBySide } = await loadStore();
    setSideBySide(true);
    hideMenu(true);
    setSideBySide(false);
    expect(menuHidden.value).toBe(false);
    setSideBySide(true);
    expect(menuHidden.value).toBe(true);
  });

  it('works without storage', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const { hideMenu, menuHidden, setSideBySide } = await loadStore();
    setSideBySide(true);
    expect(menuHidden.value).toBe(false);
    hideMenu(true);
    expect(menuHidden.value).toBe(true);
  });
});
