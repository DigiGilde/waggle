import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import ToastContainer from './ToastContainer.vue';
import { _resetToastsForTests, toastBus } from './useToast';

// The container teleports into the open modal (or <body> when none is open), so
// the rendered toasts live outside the wrapper - assert against the document.
const toasts = () => Array.from(document.body.querySelectorAll('[role="status"]'));

// The toast list is module-global, so a wrapper left mounted keeps patching a
// DOM the next test has already cleared.
const mounted: { unmount: () => void }[] = [];
function mountContainer() {
  const w = mount(ToastContainer, { attachTo: document.body });
  mounted.push(w);
  return w;
}

describe('ToastContainer', () => {
  beforeEach(() => _resetToastsForTests());
  afterEach(() => {
    while (mounted.length) mounted.pop()!.unmount();
    _resetToastsForTests();
    document.body.replaceChildren();
  });

  it('renders nothing when there are no toasts', () => {
    mountContainer();
    // v-if on the container means the container div is absent.
    expect(toasts()).toHaveLength(0);
  });

  it('renders a toast added via the bus', async () => {
    const wrapper = mountContainer();
    toastBus.add({ message: 'Hello', durationMs: 0 });
    await wrapper.vm.$nextTick();
    expect(document.body.textContent).toContain('Hello');
  });

  it('stacks multiple toasts newest-first', async () => {
    const wrapper = mountContainer();
    toastBus.add({ message: 'oldest', durationMs: 0, id: 'a' });
    toastBus.add({ message: 'middle', durationMs: 0, id: 'b' });
    toastBus.add({ message: 'newest', durationMs: 0, id: 'c' });
    await wrapper.vm.$nextTick();
    const toastEls = toasts();
    expect(toastEls).toHaveLength(3);
    expect(toastEls[0].textContent).toContain('newest');
    expect(toastEls[1].textContent).toContain('middle');
    expect(toastEls[2].textContent).toContain('oldest');
  });

  it('removes a toast when dismissed', async () => {
    const wrapper = mountContainer();
    const id = toastBus.add({ message: 'gone-soon', durationMs: 0 });
    await wrapper.vm.$nextTick();
    expect(document.body.textContent).toContain('gone-soon');
    toastBus.remove(id);
    await wrapper.vm.$nextTick();
    expect(document.body.textContent).not.toContain('gone-soon');
  });
});
