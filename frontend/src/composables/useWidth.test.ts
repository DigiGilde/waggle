import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, useTemplateRef } from 'vue';

import { useWidth } from './useWidth';

let resize: (width: number) => void;
const observer = { observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() };

function mountBox() {
  return mount({
    props: { shown: { type: Boolean, default: true } },
    setup: () => ({ width: useWidth(useTemplateRef<HTMLElement>('box'), 640) }),
    template: '<div><p v-if="shown" ref="box" /><b>{{ width }}</b></div>',
  });
}

describe('useWidth', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
        resize = (width) => callback([{ contentRect: { width } }]);
        Object.assign(this, observer);
      }
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is what was expected until it is measured', async () => {
    const box = mountBox();
    expect(box.get('b').text()).toBe('640');
    resize(500);
    await nextTick();
    expect(box.get('b').text()).toBe('500');
  });

  it('watches the element for as long as it is there', async () => {
    const box = mountBox();
    const element = box.get('p').element;
    await nextTick();
    expect(observer.observe).toHaveBeenCalledExactlyOnceWith(element);
    await box.setProps({ shown: false });
    expect(observer.unobserve).toHaveBeenCalledExactlyOnceWith(element);
    box.unmount();
    expect(observer.disconnect).toHaveBeenCalledOnce();
  });
});
