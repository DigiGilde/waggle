import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';

import { useGlobalShortcuts } from './useGlobalShortcuts';
import { setShortcutsEnabled } from '../lib/shortcuts';
import { useComposer } from '../stores/composer';
import { useSearchOverlay } from '../stores/searchOverlay';
import { useShortcutHelp } from '../stores/shortcutHelp';

const Blank = defineComponent({ render: () => null });

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/nog-te-doen', name: 'nog-te-doen', component: Blank },
      { path: '/leeslijst', name: 'reading-list', component: Blank },
    ],
  });
}

const Host = defineComponent({
  setup() {
    useGlobalShortcuts();
    return () => null;
  },
});

function press(key: string, target: EventTarget = document) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

afterEach(() => {
  useComposer().close();
  useSearchOverlay().close();
  useShortcutHelp().close();
  setShortcutsEnabled(true);
  document.body.replaceChildren();
});

describe('useGlobalShortcuts', () => {
  it('binds c, / and ? while mounted and unbinds on unmount', async () => {
    const router = makeRouter();
    const wrapper = mount(Host, { attachTo: document.body, global: { plugins: [router] } });
    await router.isReady();

    press('c');
    expect(useComposer().isOpen.value).toBe(true);
    useComposer().close();

    press('/');
    expect(useSearchOverlay().isOpen.value).toBe(true);
    press('?');
    expect(useShortcutHelp().isOpen.value).toBe(true);

    wrapper.unmount();
    useComposer().close();
    press('c');
    expect(useComposer().isOpen.value).toBe(false);
  });

  it('g then l navigates to the reading list', async () => {
    const router = makeRouter();
    const wrapper = mount(Host, { attachTo: document.body, global: { plugins: [router] } });
    await router.isReady();

    press('g');
    press('l');
    await router.isReady();
    await new Promise((r) => setTimeout(r, 0));
    expect(router.currentRoute.value.name).toBe('reading-list');

    wrapper.unmount();
  });

  // Regression: useCardKeyboardNav runs a capture-phase keydown listener on
  // the card-list container and calls stopPropagation() on j/k/arrows. When
  // the dispatcher was a bubble-phase listener, that stopPropagation meant
  // it never saw the second key of a chord, so the chord stayed armed and a
  // later unrelated "c" fired "g then c" (Concepten) instead of plain "c"
  // (compose). The dispatcher must be capture-phase on document so it always
  // sees the key first, regardless of what a descendant does with it.
  it('a pending chord does not survive a key a capture-phase container listener stops', async () => {
    const router = makeRouter();
    const push = vi.spyOn(router, 'push');
    const wrapper = mount(Host, { attachTo: document.body, global: { plugins: [router] } });
    await router.isReady();

    const container = document.createElement('div');
    document.body.appendChild(container);
    container.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'j') e.stopPropagation();
      },
      true,
    );

    press('g');
    press('j', container);
    press('c', container);

    expect(push).not.toHaveBeenCalledWith({ name: 'drafts' });
    expect(useComposer().isOpen.value).toBe(true);

    wrapper.unmount();
    container.remove();
  });

  it('does not fire while typing in an input', async () => {
    const router = makeRouter();
    const wrapper = mount(Host, { attachTo: document.body, global: { plugins: [router] } });
    await router.isReady();

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    press('c', input);
    expect(useComposer().isOpen.value).toBe(false);

    wrapper.unmount();
  });
});
