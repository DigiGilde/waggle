import { describe, it, expect } from 'vitest';

import type { Reactor } from '../types/api';
import { buildSelfReactor, reactorLabel, sortReactorsMineFirst } from './reactors';

const mk = (over: Partial<Reactor>): Reactor => ({
  user_id: 'u',
  display_name: '',
  username: '',
  avatar_version: 0,
  mine: false,
  ...over,
});

describe('reactorLabel', () => {
  it('labels mine as "Jij" regardless of name', () => {
    expect(reactorLabel(mk({ mine: true, display_name: 'Echte Naam' }))).toBe('Jij');
  });
  it('uses display_name, then username, then "onbekend"', () => {
    expect(reactorLabel(mk({ display_name: 'Sam Jansen' }))).toBe('Sam Jansen');
    expect(reactorLabel(mk({ username: 'sam' }))).toBe('sam');
    expect(reactorLabel(mk({}))).toBe('onbekend');
  });
});

describe('sortReactorsMineFirst', () => {
  it('moves mine to the front and keeps the rest in order', () => {
    const a = mk({ user_id: 'a' });
    const me = mk({ user_id: 'me', mine: true });
    const b = mk({ user_id: 'b' });
    expect(sortReactorsMineFirst([a, me, b]).map((r) => r.user_id)).toEqual(['me', 'a', 'b']);
  });
});

describe('buildSelfReactor', () => {
  it('reuses the current user when its id is known', () => {
    const cu = mk({ user_id: 'me', display_name: 'Ik', avatar_version: 5, mine: false });
    expect(buildSelfReactor(cu)).toEqual({ ...cu, mine: true });
  });
  it('falls back to an id-less placeholder', () => {
    const placeholder = { user_id: '', display_name: '', username: '', avatar_version: 0, mine: true };
    expect(buildSelfReactor(null)).toEqual(placeholder);
    expect(buildSelfReactor(mk({ user_id: '' }))).toEqual(placeholder);
  });
});
