import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';

import { clearPersonalLocalStorage } from '../lib/localTraces';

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

  it('unmount writes what was still waiting for the debounce', () => {
    const { wrapper, getResult } = mountHook('card-1');
    getResult().setText('pending');
    wrapper.unmount();
    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBe('pending');
    vi.advanceTimersByTime(500);
    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBe('pending');
  });

  it('a reload inside the debounce writes what was still waiting', () => {
    const { getResult } = mountHook('card-1');
    getResult().setText('halve zin');
    window.dispatchEvent(new Event('pagehide'));
    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBe('halve zin');
    vi.advanceTimersByTime(500);
    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBe('halve zin');
  });

  it('a reload after unmount writes nothing more', () => {
    const { wrapper, getResult } = mountHook('card-1');
    const flushes: EventListenerOrEventListenerObject[] = [];
    const remove = vi.spyOn(window, 'removeEventListener');
    getResult().setText('klaar');
    wrapper.unmount();
    for (const [type, listener] of remove.mock.calls) if (type === 'pagehide') flushes.push(listener);
    remove.mockRestore();
    expect(flushes).toHaveLength(1);
  });

  // Logout and a session that expired sweep the copies and then leave the page.
  it('writes no copy back once the session has ended, however the page is left', () => {
    const key = 'waggle:draft:reply:card-1';
    const { wrapper, getResult } = mountHook('card-1');
    getResult().setText('geheime tekst');
    clearPersonalLocalStorage();

    window.dispatchEvent(new Event('pagehide'));
    expect(window.localStorage.getItem(key)).toBeNull();

    getResult().setText('geheime tekst, en meer');
    vi.advanceTimersByTime(500);
    expect(window.localStorage.getItem(key)).toBeNull();

    getResult().setText('nog meer');
    wrapper.unmount();
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it('a composer opened after that keeps its copy again', () => {
    clearPersonalLocalStorage();
    const { getResult } = mountHook('card-1');
    getResult().setText('nieuwe sessie');
    vi.advanceTimersByTime(500);
    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBe('nieuwe sessie');
  });

  it('unmount removes the copy of a field emptied inside the debounce', () => {
    window.localStorage.setItem('waggle:draft:reply:card-1', 'hoi');
    const { wrapper, getResult } = mountHook('card-1');
    getResult().setText('');
    wrapper.unmount();
    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBeNull();
  });

  it('unmount after clear() stores nothing', () => {
    const { wrapper, getResult } = mountHook('card-1');
    getResult().setText('verzonden');
    getResult().clear();
    wrapper.unmount();
    vi.advanceTimersByTime(500);
    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBeNull();
  });

  it('unmount leaves a copy written earlier alone', () => {
    const { wrapper, getResult } = mountHook('card-1');
    getResult().setText('klaar');
    vi.advanceTimersByTime(500);
    window.localStorage.setItem('waggle:draft:reply:card-1', 'van een andere tab');
    wrapper.unmount();
    expect(window.localStorage.getItem('waggle:draft:reply:card-1')).toBe('van een andere tab');
  });

  it('keeps nothing in storage with persist off, at unmount either', () => {
    let result: ReturnType<typeof useReplyDraft> | undefined;
    const wrapper = mount(
      defineComponent({
        setup() {
          result = useReplyDraft('card-1', false);
          return {};
        },
        template: '<div />',
      }),
    );
    result!.setText('alleen in het geheugen');
    wrapper.unmount();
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
