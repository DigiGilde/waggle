import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defineComponent } from 'vue';

import { useComposeShortcut } from './useComposeShortcut';
import { useComposer } from '../stores/composer';

const Host = defineComponent({
  setup() {
    useComposeShortcut();
    return () => null;
  },
});

function pressC(target?: Element) {
  const ev = new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true });
  (target ?? document).dispatchEvent(ev);
}

beforeEach(() => {
  useComposer().close();
});

afterEach(() => {
  useComposer().close();
  document.body.replaceChildren();
});

describe('useComposeShortcut', () => {
  it('opens the composer when "c" is pressed', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    expect(useComposer().isOpen.value).toBe(false);
    pressC();
    expect(useComposer().isOpen.value).toBe(true);
    wrapper.unmount();
  });

  it('does not fire while typing in an input', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    pressC(input);
    expect(useComposer().isOpen.value).toBe(false);
    wrapper.unmount();
  });
});
