import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h, ref } from 'vue';

import { collectTabbables, deepActiveElement, useFocusTrap } from './useFocusTrap';

class TrapStubButton extends HTMLElement {
  button: HTMLButtonElement;
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    this.button = document.createElement('button');
    root.appendChild(this.button);
  }
}
if (!customElements.get('trap-stub-button')) {
  customElements.define('trap-stub-button', TrapStubButton);
}

const mounted: HTMLElement[] = [];
function attach<T extends HTMLElement>(el: T): T {
  document.body.appendChild(el);
  mounted.push(el);
  return el;
}

describe('collectTabbables', () => {
  afterEach(() => mounted.splice(0).forEach((el) => el.remove()));

  it('collects native focusables in tree order and skips tabindex=-1', () => {
    const root = attach(document.createElement('div'));
    root.innerHTML =
      '<button id="a"></button><span><input id="b" /></span>' +
      '<button id="skip" tabindex="-1"></button><a id="c" href="#"></a>';
    const ids = collectTabbables(root).map((el) => el.id);
    expect(ids).toEqual(['a', 'b', 'c']);
  });

  it('includes a contenteditable element', () => {
    const root = attach(document.createElement('div'));
    root.innerHTML = '<div id="edit" contenteditable="true"></div><div contenteditable="false"></div>';
    expect(collectTabbables(root).map((el) => el.id)).toEqual(['edit']);
  });

  it('descends into an open shadow root (web-component focusable)', () => {
    const root = attach(document.createElement('div'));
    const before = document.createElement('button');
    before.id = 'native';
    const wc = new TrapStubButton();
    root.append(before, wc);
    const found = collectTabbables(root);
    // Both the native button and the shadow <button> are collected, host last.
    expect(found).toContain(before);
    expect(found).toContain(wc.button);
  });
});

describe('deepActiveElement', () => {
  afterEach(() => mounted.splice(0).forEach((el) => el.remove()));

  it('returns the plain active element when there is no shadow focus', () => {
    const btn = attach(document.createElement('button'));
    btn.focus();
    expect(deepActiveElement()).toBe(document.activeElement);
  });

  it('skips the hidden input in the shadow root of an unchecked radio field', () => {
    const root = document.createElement('div');
    root.innerHTML = '<div id="unchecked" tabindex="-1"></div><div id="checked" tabindex="0"></div>';
    for (const field of Array.from(root.children)) {
      field.attachShadow({ mode: 'open' }).innerHTML = '<input type="radio" hidden>';
    }

    expect(collectTabbables(root).map((el) => el.id)).toEqual(['checked']);
  });
});

describe('useFocusTrap', () => {
  afterEach(() => mounted.splice(0).forEach((el) => el.remove()));

  it('wraps Tab from the last focusable back to the first', async () => {
    const Comp = defineComponent({
      setup() {
        const containerRef = ref<HTMLElement | null>(null);
        useFocusTrap(containerRef);
        return () =>
          h('div', { ref: containerRef, tabindex: '-1' }, [
            h('button', { id: 'first' }, 'first'),
            h('button', { id: 'mid' }, 'mid'),
            h('button', { id: 'last' }, 'last'),
          ]);
      },
    });
    const wrapper = mount(Comp, { attachTo: document.body });
    mounted.push(wrapper.element as HTMLElement);

    const last = wrapper.element.querySelector<HTMLElement>('#last')!;
    const first = wrapper.element.querySelector<HTMLElement>('#first')!;
    last.focus();
    const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    wrapper.element.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    // Shift+Tab from first wraps to last.
    first.focus();
    const e2 = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    wrapper.element.dispatchEvent(e2);
    expect(e2.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);

    wrapper.unmount();
  });

  it('wraps across a shadow-DOM focusable (the WCAG 2.4.3 crux)', async () => {
    const Comp = defineComponent({
      setup() {
        const containerRef = ref<HTMLElement | null>(null);
        useFocusTrap(containerRef);
        return () =>
          h('div', { ref: containerRef, tabindex: '-1' }, [
            h('button', { id: 'native-first' }, 'first'),
            h('trap-stub-button', { id: 'wc-last' }),
          ]);
      },
    });
    const wrapper = mount(Comp, { attachTo: document.body });
    mounted.push(wrapper.element as HTMLElement);

    const wc = wrapper.element.querySelector('#wc-last') as TrapStubButton;
    const first = wrapper.element.querySelector<HTMLElement>('#native-first')!;
    // The last real tab stop lives in the web component's shadow root. Before the
    // fix it was never collected, so Tab here leaked to the background.
    wc.button.focus();
    expect(deepActiveElement()).toBe(wc.button);
    const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    wrapper.element.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    wrapper.unmount();
  });
});
