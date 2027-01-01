import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearPersonalLocalStorage, personalSweeps } from './localTraces';

describe('clearPersonalLocalStorage', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('sweeps drafts, per-card keys, recents; keeps UI preferences', () => {
    window.localStorage.setItem('waggle:draft:reply:card-1', 'geheime tekst');
    window.localStorage.setItem('waggle:card:card-1:notes-visible', '1');
    window.localStorage.setItem('waggle:card:card-1:reply-visible', '1');
    window.localStorage.setItem('waggle:recent-mentions', '["alice"]');
    window.localStorage.setItem('waggle:recent-channels-v2', '["c1"]');
    window.localStorage.setItem('waggle:emoji-recents', '["+1"]');
    window.localStorage.setItem('waggle:section-collapse-v1', '{}');
    window.localStorage.setItem('waggle-theme', 'dark');

    clearPersonalLocalStorage();

    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBeNull();
    expect(window.localStorage.getItem('waggle:card:card-1:notes-visible')).toBeNull();
    expect(window.localStorage.getItem('waggle:card:card-1:reply-visible')).toBeNull();
    expect(window.localStorage.getItem('waggle:recent-mentions')).toBeNull();
    expect(window.localStorage.getItem('waggle:recent-channels-v2')).toBeNull();
    expect(window.localStorage.getItem('waggle:emoji-recents')).toBeNull();
    // Layout and theme are preferences, not personal traces.
    expect(window.localStorage.getItem('waggle:section-collapse-v1')).toBe('{}');
    expect(window.localStorage.getItem('waggle-theme')).toBe('dark');
  });

  it('is a no-op on an empty store', () => {
    expect(() => clearPersonalLocalStorage()).not.toThrow();
  });

  it('counts its sweeps, for a store that has to stop writing after one', () => {
    const before = personalSweeps();
    clearPersonalLocalStorage();
    expect(personalSweeps()).toBe(before + 1);
  });
});

describe('reloadWhenRestoredAfterSweep', () => {
  let reload: ReturnType<typeof vi.fn>;

  /** A fresh page: the count of sweeps starts at zero. */
  async function freshPage() {
    vi.resetModules();
    const traces = await import('./localTraces');
    const listen = vi.spyOn(window, 'addEventListener').mockImplementation(() => {});
    traces.reloadWhenRestoredAfterSweep();
    const [type, listener] = listen.mock.calls[0]!;
    expect(type).toBe('pageshow');
    const show = (persisted: boolean) =>
      (listener as EventListener)(Object.assign(new Event('pageshow'), { persisted }));
    return { traces, show };
  }

  beforeEach(() => {
    reload = vi.fn();
    vi.stubGlobal('location', { reload });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('starts a page over that comes out of the back-forward cache after a sweep', async () => {
    const { traces, show } = await freshPage();
    traces.clearPersonalLocalStorage();
    show(true);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('leaves a restored page alone when nothing was swept', async () => {
    const { show } = await freshPage();
    show(true);
    expect(reload).not.toHaveBeenCalled();
  });

  it('leaves an ordinary page load alone, also after a sweep', async () => {
    const { traces, show } = await freshPage();
    traces.clearPersonalLocalStorage();
    show(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
