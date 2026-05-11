import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import ToastContainer from './ToastContainer.vue';
import { _resetToastsForTests, toastBus } from './useToast';

describe('ToastContainer', () => {
  beforeEach(() => _resetToastsForTests());
  afterEach(() => _resetToastsForTests());

  it('renders nothing when there are no toasts', () => {
    const wrapper = mount(ToastContainer);
    // v-if on the container means the container div is absent.
    expect(wrapper.html()).toBe('<!--v-if-->');
  });

  it('renders a toast added via the bus', async () => {
    const wrapper = mount(ToastContainer);
    toastBus.add({ message: 'Hello', durationMs: 0 });
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain('Hello');
  });

  it('stacks multiple toasts newest-first', async () => {
    const wrapper = mount(ToastContainer);
    toastBus.add({ message: 'oldest', durationMs: 0, id: 'a' });
    toastBus.add({ message: 'middle', durationMs: 0, id: 'b' });
    toastBus.add({ message: 'newest', durationMs: 0, id: 'c' });
    await wrapper.vm.$nextTick();
    const toastEls = wrapper.findAll('[role="status"]');
    expect(toastEls).toHaveLength(3);
    expect(toastEls[0].text()).toContain('newest');
    expect(toastEls[1].text()).toContain('middle');
    expect(toastEls[2].text()).toContain('oldest');
  });

  it('removes a toast when dismissed', async () => {
    const wrapper = mount(ToastContainer);
    const id = toastBus.add({ message: 'gone-soon', durationMs: 0 });
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain('gone-soon');
    toastBus.remove(id);
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).not.toContain('gone-soon');
  });
});
