import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it } from 'vitest';
import { defineComponent, nextTick, ref } from 'vue';

import { useCardSectionVisibility } from './useCardSectionVisibility';

function mountHook(cardId: string, hasNotes: boolean) {
  let result: ReturnType<typeof useCardSectionVisibility> | undefined;
  const Comp = defineComponent({
    setup() {
      result = useCardSectionVisibility(() => cardId, () => hasNotes);
      return {};
    },
    template: '<div />',
  });
  const wrapper = mount(Comp);
  return { wrapper, getResult: () => result! };
}

// For the reactive-cardId tests: cardId/hasNotes are refs the test can move,
// same shape as CardDetailsModal reusing the same instance across a j/k step.
function mountReactiveHook(initialId: string, initialHasNotes: boolean) {
  const cardId = ref(initialId);
  const hasNotes = ref(initialHasNotes);
  let result: ReturnType<typeof useCardSectionVisibility> | undefined;
  const Comp = defineComponent({
    setup() {
      result = useCardSectionVisibility(() => cardId.value, () => hasNotes.value);
      return {};
    },
    template: '<div />',
  });
  mount(Comp);
  return { cardId, hasNotes, getResult: () => result! };
}

describe('useCardSectionVisibility', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('defaults notes to hidden when card has no notes', () => {
    const { getResult } = mountHook('c1', false);
    expect(getResult().showNotes.value).toBe(false);
  });

  it('defaults notes to shown when card already has notes', () => {
    const { getResult } = mountHook('c1', true);
    expect(getResult().showNotes.value).toBe(true);
  });

  it('stored "hidden" preference overrides hasNotes default', () => {
    window.localStorage.setItem('waggle:card:c1:notes-visible', '0');
    const { getResult } = mountHook('c1', true);
    expect(getResult().showNotes.value).toBe(false);
  });

  it('stored "shown" preference overrides empty-notes default', () => {
    window.localStorage.setItem('waggle:card:c1:notes-visible', '1');
    const { getResult } = mountHook('c1', false);
    expect(getResult().showNotes.value).toBe(true);
  });

  // A stale reply-visible pref from when the composer was toggleable must not
  // resurface: there is no button left to undo it.
  it('ignores a legacy reply-visible preference', () => {
    window.localStorage.setItem('waggle:card:c1:reply-visible', '0');
    const { getResult } = mountHook('c1', false);
    expect(getResult()).not.toHaveProperty('showReply');
  });

  it('toggleNotes flips state and persists to LocalStorage', async () => {
    const { getResult } = mountHook('c1', false);
    expect(getResult().showNotes.value).toBe(false);
    getResult().toggleNotes();
    await nextTick();
    expect(getResult().showNotes.value).toBe(true);
    expect(window.localStorage.getItem('waggle:card:c1:notes-visible')).toBe('1');
  });

  it('scopes preferences per cardId', () => {
    window.localStorage.setItem('waggle:card:card-A:notes-visible', '1');
    window.localStorage.setItem('waggle:card:card-B:notes-visible', '0');
    const { getResult: rA } = mountHook('card-A', false);
    const { getResult: rB } = mountHook('card-B', true);
    expect(rA().showNotes.value).toBe(true);
    expect(rB().showNotes.value).toBe(false);
  });

  it('ignores invalid LocalStorage values and falls back to default', () => {
    window.localStorage.setItem('waggle:card:c1:notes-visible', 'garbage');
    const { getResult } = mountHook('c1', true);
    expect(getResult().showNotes.value).toBe(true);
  });

  // Stepping (j/k) reuses the same modal instance instead of remounting it,
  // so showNotes must follow a cardId that changes underneath it.
  describe('reactive cardId (stepping between cards)', () => {
    it('re-derives showNotes for the new card on step', async () => {
      window.localStorage.setItem('waggle:card:card-B:notes-visible', '1');
      const { cardId, hasNotes, getResult } = mountReactiveHook('card-A', false);
      expect(getResult().showNotes.value).toBe(false);

      cardId.value = 'card-B';
      hasNotes.value = false;
      await nextTick();
      expect(getResult().showNotes.value).toBe(true);
    });

    it('does not persist the card-change reset as an explicit preference', async () => {
      const { cardId, hasNotes, getResult } = mountReactiveHook('card-A', false);
      cardId.value = 'card-B';
      hasNotes.value = true;
      await nextTick();
      expect(getResult().showNotes.value).toBe(true);
      // No stored pref for card-B - the true above came from hasNotes, not
      // from a toggle, and must not have been written to LocalStorage.
      expect(window.localStorage.getItem('waggle:card:card-B:notes-visible')).toBeNull();
    });

    it('toggling after a step writes to the NEW card, not the old one', async () => {
      const { cardId, getResult } = mountReactiveHook('card-A', false);
      cardId.value = 'card-B';
      await nextTick();
      getResult().toggleNotes();
      await nextTick();
      expect(window.localStorage.getItem('waggle:card:card-A:notes-visible')).toBeNull();
      expect(window.localStorage.getItem('waggle:card:card-B:notes-visible')).toBe('1');
    });

    it('stepping back to card A still shows its own earlier toggle', async () => {
      const { cardId, getResult } = mountReactiveHook('card-A', false);
      getResult().toggleNotes(); // card-A -> shown
      await nextTick();
      cardId.value = 'card-B';
      await nextTick();
      expect(getResult().showNotes.value).toBe(false);
      cardId.value = 'card-A';
      await nextTick();
      expect(getResult().showNotes.value).toBe(true);
    });
  });
});
