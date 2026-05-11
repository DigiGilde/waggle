import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';

import { useReplyDraft } from './useReplyDraft';

// Helper: mount a component that calls the composable
function mountHook(cardId: string) {
  let result: ReturnType<typeof useReplyDraft> | undefined;
  const Comp = defineComponent({
    setup() {
      result = useReplyDraft(cardId);
      return {};
    },
    template: '<div />',
  });
  const wrapper = mount(Comp);
  return { wrapper, getResult: () => result! };
}

describe('useReplyDraft', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns empty string when no draft stored', () => {
    const { getResult } = mountHook('card-1');
    expect(getResult().text.value).toBe('');
  });

  it('reads existing draft from LocalStorage on mount', () => {
    window.localStorage.setItem('waggle:draft:reply:card-1', 'hoi');
    const { getResult } = mountHook('card-1');
    expect(getResult().text.value).toBe('hoi');
  });

  it('writes draft to LS after debounce (500ms)', () => {
    const { getResult } = mountHook('card-1');
    getResult().setText('nieuw');
    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBeNull();
    vi.advanceTimersByTime(500);
    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBe('nieuw');
  });

  it('clear() removes the LS entry synchronously', () => {
    window.localStorage.setItem('waggle:draft:reply:card-1', 'hoi');
    const { getResult } = mountHook('card-1');
    getResult().clear();
    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBeNull();
    expect(getResult().text.value).toBe('');
  });

  it('scopes drafts per cardId', () => {
    window.localStorage.setItem('waggle:draft:reply:card-A', 'A-draft');
    window.localStorage.setItem('waggle:draft:reply:card-B', 'B-draft');
    const { getResult: rA } = mountHook('card-A');
    const { getResult: rB } = mountHook('card-B');
    expect(rA().text.value).toBe('A-draft');
    expect(rB().text.value).toBe('B-draft');
  });

  it('unmount cancels pending debounced write', () => {
    const { wrapper, getResult } = mountHook('card-1');
    getResult().setText('pending');
    wrapper.unmount();
    vi.advanceTimersByTime(500);
    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBeNull();
  });

  it('clear() cancels a pending write', () => {
    const { getResult } = mountHook('card-1');
    getResult().setText('pending');
    getResult().clear();
    vi.advanceTimersByTime(500);
    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBeNull();
  });
});
