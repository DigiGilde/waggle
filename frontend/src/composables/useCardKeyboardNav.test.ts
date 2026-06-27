import { defineComponent, h, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';

import { useCardKeyboardNav, type CardNavGroup } from './useCardKeyboardNav';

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
