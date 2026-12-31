import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'waggle:hidden-panels-v1';

/** The module reads the stored choice once, as it loads. */
async function loadStore() {
  vi.resetModules();
  return import('./hiddenPanels');
}

describe('hiddenPanels', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('hides each panel by itself', async () => {
    const { hidePanel, isPanelHidden } = await loadStore();
    expect(isPanelHidden('menu')).toBe(false);
    hidePanel('menu', true);
    hidePanel('channels', true);
    hidePanel('menu', false);
    expect(['menu', 'teams', 'channels'].map((id) => isPanelHidden(id as 'menu'))).toEqual([false, false, true]);
  });

  it('remembers the choice', async () => {
    (await loadStore()).hidePanel('teams', true);
    let store = await loadStore();
    expect(store.isPanelHidden('teams')).toBe(true);
    expect(store.isPanelHidden('menu')).toBe(false);

    store.hidePanel('teams', false);
    store = await loadStore();
    expect(store.isPanelHidden('teams')).toBe(false);
  });

  it.each(['nonsense', '"menu"', 'null', '{"menu":true}'])('starts with every panel when %s was stored', async (kept) => {
    localStorage.setItem(KEY, kept);
    expect((await loadStore()).isPanelHidden('menu')).toBe(false);
  });

  it('works without storage', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const { hidePanel, isPanelHidden } = await loadStore();
    expect(isPanelHidden('menu')).toBe(false);
    hidePanel('menu', true);
    expect(isPanelHidden('menu')).toBe(true);
  });
});
