import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import SearchRow from './SearchRow.vue';
import { resetSearchOverlay, useSearchOverlay } from '../../stores/searchOverlay';

function mountRow(initial = '') {
  const value = ref(initial);
  const wrapper = mount(SearchRow, {
    props: {
      value: value.value,
      onChange: (v: string) => { value.value = v; wrapper.setProps({ value: v }); },
      placeholder: 'Zoek...',
      label: 'Zoeken',
    },
    attachTo: document.body,
  });
  return { wrapper, value };
}

describe('SearchRow', () => {
  beforeEach(() => {
    resetSearchOverlay();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('does not render when overlay is closed', () => {
    const { wrapper } = mountRow();
    expect(wrapper.find('nldd-search-field').exists()).toBe(false);
    wrapper.unmount();
  });

  it('renders and focuses the field when overlay opens', async () => {
    const overlay = useSearchOverlay();
    // The stub cannot take focus, so watch the call. The e2e specs see the focus.
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    const { wrapper } = mountRow();
    overlay.open();
    await wrapper.vm.$nextTick();
    await new Promise((r) => setTimeout(r, 0));
    expect(wrapper.find('nldd-search-field').exists()).toBe(true);
    expect(focus).toHaveBeenCalled();
    wrapper.unmount();
  });

  it('takes focus back when it is asked for while open', async () => {
    const overlay = useSearchOverlay();
    const { wrapper } = mountRow();
    overlay.open();
    await flushPromises();
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    overlay.open();
    await flushPromises();
    expect(focus).toHaveBeenCalledOnce();
    wrapper.unmount();
  });

  // The card that led to the page they come back from gets it (restoreScroll).
  it('leaves focus alone on a list that was narrowed down before', async () => {
    useSearchOverlay().open();
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    const { wrapper } = mountRow('notaris');
    await flushPromises();
    expect(wrapper.find('nldd-search-field').exists()).toBe(true);
    expect(focus).not.toHaveBeenCalled();
    useSearchOverlay().open();
    await flushPromises();
    expect(focus).toHaveBeenCalledOnce();
    wrapper.unmount();
  });

  it('calls onChange when typing', async () => {
    const overlay = useSearchOverlay();
    const onChange = vi.fn();
    const wrapper = mount(SearchRow, {
      props: { value: '', onChange, placeholder: 'p', label: 'l' },
      attachTo: document.body,
    });
    overlay.open();
    await wrapper.vm.$nextTick();
    const input = wrapper.find('nldd-search-field');
    await input.trigger('input', { detail: { value: 'foo' } });
    expect(onChange).toHaveBeenCalledWith('foo');
    wrapper.unmount();
  });

  it('Escape closes the overlay and clears the value', async () => {
    const overlay = useSearchOverlay();
    const onChange = vi.fn();
    const wrapper = mount(SearchRow, {
      props: { value: 'typed', onChange, placeholder: 'p', label: 'l' },
      attachTo: document.body,
    });
    overlay.open();
    await wrapper.vm.$nextTick();
    const input = wrapper.find('nldd-search-field');
    await input.trigger('keydown', { key: 'Escape' });
    expect(onChange).toHaveBeenCalledWith('');
    expect(overlay.isOpen.value).toBe(false);
    wrapper.unmount();
  });

  it('close button closes the overlay and clears the value', async () => {
    const overlay = useSearchOverlay();
    const onChange = vi.fn();
    const wrapper = mount(SearchRow, {
      props: { value: 'typed', onChange, placeholder: 'p', label: 'l' },
      attachTo: document.body,
    });
    overlay.open();
    await wrapper.vm.$nextTick();
    await wrapper.find('nldd-button[accessible-label="Zoeken sluiten"]').trigger('click');
    expect(onChange).toHaveBeenCalledWith('');
    expect(overlay.isOpen.value).toBe(false);
    wrapper.unmount();
  });
});
