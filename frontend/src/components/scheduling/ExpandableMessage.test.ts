import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import { _resetUnfoldedForTests } from '../../stores/unfoldedMessages';
import ExpandableMessage from './ExpandableMessage.vue';

// happy-dom does no layout: the widths a link cut short by its ellipsis reports
// are stubbed, and the ResizeObserver the component listens to is fired by hand.
let fireResize = () => {};

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        fireResize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  _resetUnfoldedForTests();
});

function mountWithLink() {
  return mount(ExpandableMessage, {
    props: { postId: 'post-1', source: 'Zie https://example.org/lang voor de details.' },
  });
}

function setWidths(link: Element, scrollWidth: number, clientWidth: number): void {
  Object.defineProperty(link, 'scrollWidth', { value: scrollWidth, configurable: true });
  Object.defineProperty(link, 'clientWidth', { value: clientWidth, configurable: true });
}

async function resize(): Promise<void> {
  fireResize();
  await nextTick();
}

describe('ExpandableMessage link ellipsis', () => {
  it('offers "Meer lezen" when the ellipsis cuts a link short', async () => {
    const wrapper = mountWithLink();
    expect(wrapper.find('nldd-button').exists()).toBe(false);

    setWidths(wrapper.get('a').element, 1856, 480);
    await resize();

    expect(wrapper.find('nldd-button[text="Meer lezen"]').exists()).toBe(true);
  });

  it('offers nothing when the link fits', async () => {
    const wrapper = mountWithLink();

    setWidths(wrapper.get('a').element, 480, 480);
    await resize();

    expect(wrapper.find('nldd-button').exists()).toBe(false);
  });

  it('ignores a pixel of rounding between the two widths', async () => {
    const wrapper = mountWithLink();

    setWidths(wrapper.get('a').element, 481, 480);
    await resize();

    expect(wrapper.find('nldd-button').exists()).toBe(false);
  });
});

describe('ExpandableMessage unfolded', () => {
  const long = (postId: string) => mount(ExpandableMessage, { props: { postId, source: 'Een regel. '.repeat(100) } });
  const button = (wrapper: ReturnType<typeof long>) => wrapper.get('nldd-button').attributes('text');

  it('still is when the reader comes back to it, and the others are not', async () => {
    const wrapper = long('post-1');
    await wrapper.get('nldd-button').trigger('click');
    expect(button(wrapper)).toBe('Inklappen');
    wrapper.unmount();

    expect(button(long('post-1'))).toBe('Inklappen');
    expect(button(long('post-2'))).toBe('Meer lezen');
  });
});
