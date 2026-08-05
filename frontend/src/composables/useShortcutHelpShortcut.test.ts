import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defineComponent } from 'vue';

import { useShortcutHelpShortcut } from './useShortcutHelpShortcut';
import { useShortcutHelp } from '../stores/shortcutHelp';

const Host = defineComponent({
  setup() {
    useShortcutHelpShortcut();
    return () => null;
  },
});

function pressHelp(target?: Element) {
  const ev = new KeyboardEvent('keydown', {
    key: '?',
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  (target ?? document).dispatchEvent(ev);
}

beforeEach(() => {
  useShortcutHelp().close();
});

afterEach(() => {
  useShortcutHelp().close();
  document.body.replaceChildren();
});

describe('useShortcutHelpShortcut', () => {
  it('opens the help when "?" is pressed', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    expect(useShortcutHelp().isOpen.value).toBe(false);
    pressHelp();
    expect(useShortcutHelp().isOpen.value).toBe(true);
    wrapper.unmount();
  });

  it('does not fire while typing in an input', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    pressHelp(input);
    expect(useShortcutHelp().isOpen.value).toBe(false);
    wrapper.unmount();
  });
});
