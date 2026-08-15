import { beforeEach, describe, expect, it } from 'vitest';

import { clearPersonalLocalStorage } from './localTraces';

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
});
