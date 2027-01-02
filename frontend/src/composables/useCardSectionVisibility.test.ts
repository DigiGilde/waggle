import { beforeEach, describe, expect, it } from 'vitest';

import { useCardSectionVisibility } from './useCardSectionVisibility';

describe('useCardSectionVisibility', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('defaults notes to hidden when card has no notes', () => {
    const { showNotes } = useCardSectionVisibility('c1', false);
    expect(showNotes.value).toBe(false);
  });

  it('defaults notes to shown when card already has notes', () => {
    const { showNotes } = useCardSectionVisibility('c1', true);
    expect(showNotes.value).toBe(true);
  });

  it('stored "hidden" preference overrides hasNotes default', () => {
    window.localStorage.setItem('waggle:card:c1:notes-visible', '0');
    const { showNotes } = useCardSectionVisibility('c1', true);
    expect(showNotes.value).toBe(false);
  });

  it('stored "shown" preference overrides empty-notes default', () => {
    window.localStorage.setItem('waggle:card:c1:notes-visible', '1');
    const { showNotes } = useCardSectionVisibility('c1', false);
    expect(showNotes.value).toBe(true);
  });

  // A stale reply-visible pref from when the composer was toggleable must not
  // resurface: there is no button left to undo it.
  it('ignores a legacy reply-visible preference', () => {
    window.localStorage.setItem('waggle:card:c1:reply-visible', '0');
    expect(useCardSectionVisibility('c1', false)).not.toHaveProperty('showReply');
  });

  it('toggleNotes flips state and persists to LocalStorage', () => {
    const { showNotes, toggleNotes } = useCardSectionVisibility('c1', false);
    expect(showNotes.value).toBe(false);
    // Only a choice is kept, not the default.
    expect(window.localStorage.getItem('waggle:card:c1:notes-visible')).toBeNull();
    toggleNotes();
    expect(showNotes.value).toBe(true);
    expect(window.localStorage.getItem('waggle:card:c1:notes-visible')).toBe('1');
  });

  it('scopes preferences per cardId', () => {
    window.localStorage.setItem('waggle:card:card-A:notes-visible', '1');
    window.localStorage.setItem('waggle:card:card-B:notes-visible', '0');
    expect(useCardSectionVisibility('card-A', false).showNotes.value).toBe(true);
    expect(useCardSectionVisibility('card-B', true).showNotes.value).toBe(false);
  });

  it('ignores invalid LocalStorage values and falls back to default', () => {
    window.localStorage.setItem('waggle:card:c1:notes-visible', 'garbage');
    const { showNotes } = useCardSectionVisibility('c1', true);
    expect(showNotes.value).toBe(true);
  });
});
