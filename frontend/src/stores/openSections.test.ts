import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'waggle:open-sections-v1';

/** The module reads the stored choices once, as it loads. */
async function loadStore() {
  vi.resetModules();
  return import('./openSections');
}

describe('openSections', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('remembers each choice, and nothing about the rest', async () => {
    let store = await loadStore();
    expect(store.openSections.value).toEqual({});
    store.setSectionOpen('a', false);
    store.setSectionOpen('b', true);
    store.setSectionOpen('a', true);
    store.setSectionOpen('c', false);

    store = await loadStore();
    expect(store.openSections.value).toEqual({ a: true, b: true, c: false });
  });

  it.each(['nonsense', 'null', '7', '[]', '{"a":"yes"}'])('starts without choices when %s was stored', async (kept) => {
    localStorage.setItem(KEY, kept);
    expect((await loadStore()).openSections.value).toEqual({});
  });

  it('works without storage', async () => {
    const { openSections, setSectionOpen } = await loadStore();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    setSectionOpen('a', false);
    expect(openSections.value).toEqual({ a: false });
  });
});
