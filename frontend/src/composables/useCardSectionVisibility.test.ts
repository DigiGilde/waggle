import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it } from 'vitest';
import { defineComponent, nextTick } from 'vue';

import { useCardSectionVisibility } from './useCardSectionVisibility';

function mountHook(cardId: string, hasNotes: boolean) {
  let result: ReturnType<typeof useCardSectionVisibility> | undefined;
  const Comp = defineComponent({
    setup() {
      result = useCardSectionVisibility(cardId, hasNotes);
      return {};
    },
    template: '<div />',
  });
  const wrapper = mount(Comp);
  return { wrapper, getResult: () => result! };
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

  it('defaults reply composer to shown', () => {
    const { getResult } = mountHook('c1', false);
    expect(getResult().showReply.value).toBe(true);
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

  it('stored "hidden" preference applies to reply composer', () => {
    window.localStorage.setItem('waggle:card:c1:reply-visible', '0');
    const { getResult } = mountHook('c1', false);
    expect(getResult().showReply.value).toBe(false);
  });

  it('toggleNotes flips state and persists to LocalStorage', async () => {
    const { getResult } = mountHook('c1', false);
    expect(getResult().showNotes.value).toBe(false);
    getResult().toggleNotes();
    await nextTick();
    expect(getResult().showNotes.value).toBe(true);
    expect(window.localStorage.getItem('waggle:card:c1:notes-visible')).toBe('1');
  });

  it('toggleReply flips state and persists to LocalStorage', async () => {
    const { getResult } = mountHook('c1', false);
    expect(getResult().showReply.value).toBe(true);
    getResult().toggleReply();
    await nextTick();
    expect(getResult().showReply.value).toBe(false);
    expect(window.localStorage.getItem('waggle:card:c1:reply-visible')).toBe('0');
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
});
