import { defineComponent, h, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Router } from 'vue-router';

import { focusAdjacentCard, useCardKeyboardNav, type CardNavGroup } from './useCardKeyboardNav';
import { createShortcutDispatcher, setShortcutsEnabled } from '../lib/shortcuts';

// Two sections: group 0 = a,b,c and group 1 = x. Each card is a tabindex=0
// wrapper (like the reading-list <li>) holding one button.
const GROUPS: CardNavGroup[] = [{ cardIds: ['a', 'b', 'c'] }, { cardIds: ['x'] }];

function card(id: string) {
  return h('div', { 'data-card-id': id, tabindex: '0' }, [h('button', {}, id)]);
}

const Host = defineComponent({
  setup() {
    const container = ref<HTMLElement | null>(null);
    useCardKeyboardNav({ containerRef: container, getGroups: () => GROUPS });
    return () => h('div', { ref: container }, [card('a'), card('b'), card('c'), card('x')]);
  },
});

// Mirrors SortableSection's real markup: a non-focusable <li data-card-id>
// wraps a focusable child that repeats the same data-card-id (CardRow's own
// root). document.querySelector resolves the outer, ancestor <li> first;
// getFocusableWithin must still fall through to the inner tabbable element.
function wrappedCard(id: string) {
  return h('li', { 'data-card-id': id }, [
    h('div', { 'data-card-id': id, tabindex: '0' }, [h('button', {}, id)]),
  ]);
}

const WrappedHost = defineComponent({
  setup() {
    const container = ref<HTMLElement | null>(null);
    useCardKeyboardNav({ containerRef: container, getGroups: () => [{ cardIds: ['a', 'b'] }] });
    return () => h('ul', { ref: container }, [wrappedCard('a'), wrappedCard('b')]);
  },
});

function innerCardEl(id: string): HTMLElement {
  const matches = document.querySelectorAll<HTMLElement>(`[data-card-id="${id}"]`);
  const el = matches[matches.length - 1];
  if (!el) throw new Error(`card ${id} not found`);
  return el;
}

// Card 'a' holds an input instead of a button, to assert the editable-target guard.
const EditHost = defineComponent({
  setup() {
    const container = ref<HTMLElement | null>(null);
    useCardKeyboardNav({ containerRef: container, getGroups: () => [{ cardIds: ['a'] }] });
    return () =>
      h('div', { ref: container }, [
        h('div', { 'data-card-id': 'a', tabindex: '0' }, [h('input', { id: 'inp' })]),
      ]);
  },
});

function cardEl(id: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-card-id="${id}"]`);
  if (!el) throw new Error(`card ${id} not found`);
  return el;
}

function press(target: EventTarget, key: string) {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(ev);
  return ev;
}

describe('useCardKeyboardNav - Home/End', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('Home focuses the first card in the same group', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('c').focus();

    press(cardEl('c'), 'Home');
    expect(document.activeElement).toBe(cardEl('a'));

    wrapper.unmount();
  });

  it('End focuses the last card in the same group', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('a').focus();

    press(cardEl('a'), 'End');
    expect(document.activeElement).toBe(cardEl('c'));

    wrapper.unmount();
  });

  it('Home/End stay within the group (no cross-group jump)', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('x').focus();

    // 'x' is the only card in its group: Home and End are both no-ops there,
    // they must NOT jump into the other group's cards.
    press(cardEl('x'), 'Home');
    expect(document.activeElement).toBe(cardEl('x'));
    press(cardEl('x'), 'End');
    expect(document.activeElement).toBe(cardEl('x'));

    wrapper.unmount();
  });

  it('Home on the first card is a no-op and is left to the browser', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('a').focus();

    const ev = press(cardEl('a'), 'Home');
    expect(document.activeElement).toBe(cardEl('a'));
    expect(ev.defaultPrevented).toBe(false);

    wrapper.unmount();
  });

  it('Home inside an editable field is left to the browser', () => {
    const wrapper = mount(EditHost, { attachTo: document.body });
    const input = document.querySelector<HTMLInputElement>('#inp')!;
    input.focus();

    const ev = press(input, 'Home');
    expect(document.activeElement).toBe(input);
    expect(ev.defaultPrevented).toBe(false);

    wrapper.unmount();
  });
});

describe('useCardKeyboardNav - j/k and cross-section flow', () => {
  afterEach(() => {
    setShortcutsEnabled(true);
    document.body.innerHTML = '';
  });

  it('j moves to the next card like ArrowDown', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('a').focus();
    press(cardEl('a'), 'j');
    expect(document.activeElement).toBe(cardEl('b'));
    wrapper.unmount();
  });

  it('k moves to the previous card like ArrowUp', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('b').focus();
    press(cardEl('b'), 'k');
    expect(document.activeElement).toBe(cardEl('a'));
    wrapper.unmount();
  });

  it('ArrowDown at the end of a group continues to the next group', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('c').focus();
    press(cardEl('c'), 'ArrowDown');
    expect(document.activeElement).toBe(cardEl('x'));
    wrapper.unmount();
  });

  it('ArrowUp at the start of a group continues to the LAST card of the previous group', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('x').focus();
    press(cardEl('x'), 'ArrowUp');
    expect(document.activeElement).toBe(cardEl('c'));
    wrapper.unmount();
  });

  it('ArrowUp on the very first card stays a browser no-op', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('a').focus();
    const ev = press(cardEl('a'), 'ArrowUp');
    expect(document.activeElement).toBe(cardEl('a'));
    expect(ev.defaultPrevented).toBe(false);
    wrapper.unmount();
  });

  it('j does nothing while shortcuts are disabled (arrows still work)', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    setShortcutsEnabled(false);
    cardEl('a').focus();
    press(cardEl('a'), 'j');
    expect(document.activeElement).toBe(cardEl('a'));
    press(cardEl('a'), 'ArrowDown');
    expect(document.activeElement).toBe(cardEl('b'));
    wrapper.unmount();
  });

  it('Alt+ArrowDown is left to the section handler, not treated as navigation', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('a').focus();

    const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true });
    cardEl('a').dispatchEvent(ev);

    expect(document.activeElement).toBe(cardEl('a'));
    expect(ev.defaultPrevented).toBe(false);
    wrapper.unmount();
  });

  it('Shift+ArrowDown does nothing (reserved for a future "extend selection" gesture)', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('a').focus();

    const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true });
    cardEl('a').dispatchEvent(ev);

    expect(document.activeElement).toBe(cardEl('a'));
    expect(ev.defaultPrevented).toBe(false);
    wrapper.unmount();
  });
});

describe('useCardKeyboardNav - focusAdjacentCard', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('is a no-op without a mounted card list', () => {
    expect(() => focusAdjacentCard('a')).not.toThrow();
  });

  it('focuses the next card in the group for a middle card', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    focusAdjacentCard('b');
    expect(document.activeElement).toBe(cardEl('c'));
    wrapper.unmount();
  });

  it('focuses the previous card when the acted-on card was last in its group', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    focusAdjacentCard('c');
    expect(document.activeElement).toBe(cardEl('b'));
    wrapper.unmount();
  });

  it('does nothing, and does not throw, when it is the only card in its group', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('x').focus();
    expect(() => focusAdjacentCard('x')).not.toThrow();
    expect(document.activeElement).toBe(cardEl('x'));
    wrapper.unmount();
  });

  it('resolves through a non-focusable data-card-id wrapper (like SortableSection\'s <li>) to the real focusable card', () => {
    const wrapper = mount(WrappedHost, { attachTo: document.body });
    innerCardEl('a').focus();
    focusAdjacentCard('a');
    expect(document.activeElement).toBe(innerCardEl('b'));
    wrapper.unmount();
  });
});

// The container listener only sees keydowns that reach the container; a cold
// page has focus on document.body, which never bubbles into it. This entry
// point lives in the document-wide shortcut dispatcher instead (lib/shortcuts.ts),
// so these tests wire that dispatcher up the same way the real app does
// (useGlobalShortcuts.ts): capture phase, on document.
describe('useCardKeyboardNav - j/k cold start via the shortcut registry', () => {
  let dispatch: (e: KeyboardEvent) => void;
  const push = vi.fn();

  beforeEach(() => {
    push.mockReset();
    const router = { push } as unknown as Router;
    dispatch = createShortcutDispatcher({ router });
    document.addEventListener('keydown', dispatch, true);
  });

  afterEach(() => {
    document.removeEventListener('keydown', dispatch, true);
    setShortcutsEnabled(true);
    document.body.innerHTML = '';
  });

  it('j focuses the first card when no card has focus yet', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    document.body.focus();

    const ev = new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true });
    document.body.dispatchEvent(ev);

    expect(document.activeElement).toBe(cardEl('a'));
    wrapper.unmount();
  });

  it('k focuses the first card when no card has focus yet', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    document.body.focus();

    const ev = new KeyboardEvent('keydown', { key: 'k', bubbles: true, cancelable: true });
    document.body.dispatchEvent(ev);

    expect(document.activeElement).toBe(cardEl('a'));
    wrapper.unmount();
  });

  it('ArrowDown with no card focused is left to the browser', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    document.body.focus();

    const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    document.body.dispatchEvent(ev);

    expect(document.activeElement).toBe(document.body);
    expect(ev.defaultPrevented).toBe(false);
    wrapper.unmount();
  });

  it('j does not steal focus while the setting is off', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    setShortcutsEnabled(false);
    document.body.focus();

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true }));

    expect(document.activeElement).toBe(document.body);
    wrapper.unmount();
  });

  it('j is a no-op when a card already has focus (container keeps owning it)', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('a').focus();

    // Dispatched straight on the focused card so it reaches both the document
    // dispatcher (capture) and the container listener (capture, on the way down).
    const ev = new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true });
    cardEl('a').dispatchEvent(ev);

    // The container's own handler moves to 'b', proving the cold-start entry
    // point stayed out of the way instead of re-focusing 'a'.
    expect(document.activeElement).toBe(cardEl('b'));
    wrapper.unmount();
  });

  it('the k of a "g k" chord navigates without also moving focus up', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    cardEl('b').focus();

    press(cardEl('b'), 'g');
    press(cardEl('b'), 'k');

    expect(push).toHaveBeenCalledWith({ name: 'channels' });
    expect(document.activeElement).toBe(cardEl('b'));
    wrapper.unmount();
  });
});
