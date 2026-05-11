import { mount } from '@vue/test-utils';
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
  });

  it('does not render when overlay is closed', () => {
    const { wrapper } = mountRow();
    expect(wrapper.find('input[type="search"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('renders and focuses the input when overlay opens', async () => {
    const overlay = useSearchOverlay();
    const { wrapper } = mountRow();
    overlay.open();
    await wrapper.vm.$nextTick();
    await new Promise((r) => setTimeout(r, 0));
    const input = wrapper.find('input[type="search"]');
    expect(input.exists()).toBe(true);
    expect(document.activeElement).toBe(input.element);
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
    const input = wrapper.find('input[type="search"]');
    await input.setValue('foo');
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
    const input = wrapper.find('input[type="search"]');
    await input.trigger('keydown', { key: 'Escape' });
    expect(onChange).toHaveBeenCalledWith('');
    expect(overlay.isOpen.value).toBe(false);
    wrapper.unmount();
  });

  it('clear button closes the overlay and clears the value', async () => {
    const overlay = useSearchOverlay();
    const onChange = vi.fn();
    const wrapper = mount(SearchRow, {
      props: { value: 'typed', onChange, placeholder: 'p', label: 'l' },
      attachTo: document.body,
    });
    overlay.open();
    await wrapper.vm.$nextTick();
    await wrapper.find('button[aria-label="Zoeken sluiten"]').trigger('click');
    expect(onChange).toHaveBeenCalledWith('');
    expect(overlay.isOpen.value).toBe(false);
    wrapper.unmount();
  });
});
