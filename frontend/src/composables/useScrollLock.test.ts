import { defineComponent, h, nextTick, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';

import { useScrollLock } from './useScrollLock';

const Host = defineComponent({
  setup() {
    useScrollLock();
    return () => h('div');
  },
});

afterEach(() => {
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('useScrollLock', () => {
  it('locks body scroll on mount', () => {
    const w = mount(Host, { attachTo: document.body });
    expect(document.body.style.overflow).toBe('hidden');
    w.unmount();
  });

  it('restores overflow on unmount', () => {
    const w = mount(Host, { attachTo: document.body });
    w.unmount();
    expect(document.body.style.overflow).toBe('');
  });

  it('restores the previous inline overflow value, not just empty', () => {
    document.body.style.overflow = 'scroll';
    const w = mount(Host, { attachTo: document.body });
    expect(document.body.style.overflow).toBe('hidden');
    w.unmount();
    expect(document.body.style.overflow).toBe('scroll');
  });

  it('stays locked until the last of nested overlays unmounts (ref-count)', () => {
    const a = mount(Host, { attachTo: document.body });
    const b = mount(Host, { attachTo: document.body });
    expect(document.body.style.overflow).toBe('hidden');

    a.unmount();
    expect(document.body.style.overflow).toBe('hidden'); // still locked by b

    b.unmount();
    expect(document.body.style.overflow).toBe(''); // now restored
  });

  it('follows one that stays mounted while it is closed', async () => {
    const isOpen = ref(false);
    const overflow = () => document.body.style.overflow;
    const w = mount(defineComponent({
      setup() {
        useScrollLock(isOpen);
        return () => h('div');
      },
    }), { attachTo: document.body });
    expect(overflow()).toBe('');

    isOpen.value = true;
    await nextTick();
    expect(overflow()).toBe('hidden');
    isOpen.value = false;
    await nextTick();
    expect(overflow()).toBe('');

    isOpen.value = true;
    await nextTick();
    w.unmount();
    expect(overflow()).toBe('');
  });

  it('gives back just its own lock', async () => {
    const isOpen = ref(false);
    const other = mount(Host, { attachTo: document.body });
    const w = mount(defineComponent({
      setup() {
        useScrollLock(isOpen);
        return () => h('div');
      },
    }), { attachTo: document.body });
    w.unmount();
    expect(document.body.style.overflow).toBe('hidden');
    other.unmount();
    expect(document.body.style.overflow).toBe('');
  });
});
