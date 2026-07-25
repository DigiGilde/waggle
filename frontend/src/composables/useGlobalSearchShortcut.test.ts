import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useGlobalSearchShortcut } from './useGlobalSearchShortcut';
import { resetSearchOverlay, useSearchOverlay } from '../stores/searchOverlay';

const Host = defineComponent({
  setup() {
    useGlobalSearchShortcut();
    return () => h('div');
  },
});

function pressSlash(target: EventTarget) {
  const ev = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
  target.dispatchEvent(ev);
  return ev;
}

describe('useGlobalSearchShortcut', () => {
  beforeEach(() => {
    resetSearchOverlay();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('opens search overlay when "/" is pressed outside an input', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    const overlay = useSearchOverlay();
    expect(overlay.isOpen.value).toBe(false);

    pressSlash(document);
    expect(overlay.isOpen.value).toBe(true);

    wrapper.unmount();
  });

  it('does not open when "/" is pressed inside an input', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    const input = document.createElement('input');
    document.body.appendChild(input);

    pressSlash(input);
    const overlay = useSearchOverlay();
    expect(overlay.isOpen.value).toBe(false);

    wrapper.unmount();
  });

  it('does not open when "/" is pressed inside a textarea', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    const ta = document.createElement('textarea');
    document.body.appendChild(ta);

    pressSlash(ta);
    const overlay = useSearchOverlay();
    expect(overlay.isOpen.value).toBe(false);

    wrapper.unmount();
  });

  it('ignores Ctrl+/, Cmd+/, Alt+/', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    for (const mod of ['ctrlKey', 'metaKey', 'altKey'] as const) {
      const ev = new KeyboardEvent('keydown', { key: '/', [mod]: true, bubbles: true });
      document.dispatchEvent(ev);
    }
    const overlay = useSearchOverlay();
    expect(overlay.isOpen.value).toBe(false);
    wrapper.unmount();
  });

  it('does not open when a modal dialog is open (it owns the keyboard)', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);

    pressSlash(document);
    const overlay = useSearchOverlay();
    expect(overlay.isOpen.value).toBe(false);

    wrapper.unmount();
  });

  it('removes the listener on unmount', () => {
    const wrapper = mount(Host, { attachTo: document.body });
    wrapper.unmount();
    pressSlash(document);
    const overlay = useSearchOverlay();
    expect(overlay.isOpen.value).toBe(false);
  });
});
