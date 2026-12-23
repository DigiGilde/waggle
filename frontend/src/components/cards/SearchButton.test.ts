import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isPhone } from '../../stores/menuPanel';
import { resetSearchOverlay, useSearchOverlay } from '../../stores/searchOverlay';
import SearchButton from './SearchButton.vue';

enableAutoUnmount(afterEach);

describe('SearchButton', () => {
  const overlay = useSearchOverlay();

  beforeEach(() => resetSearchOverlay());
  afterEach(() => {
    isPhone.value = false;
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it.each([[false, 'nldd-button'], [true, 'nldd-icon-button']] as const)(
    'opens the search row (phone: %s)',
    async (phone, tag) => {
      isPhone.value = phone;
      const button = mount(SearchButton).get(tag);
      expect(button.attributes('text')).toBe('Zoek in deze lijst');
      await button.trigger('click');
      expect(overlay.isOpen.value).toBe(true);
    },
  );

  it('takes the focus that goes with the row', async () => {
    const button = mount(SearchButton, { attachTo: document.body }).get<HTMLElement>('nldd-button').element;
    const focus = vi.spyOn(button, 'focus');
    overlay.open();
    await flushPromises();
    expect(focus).not.toHaveBeenCalled();
    overlay.close();
    await flushPromises();
    expect(focus).toHaveBeenCalledOnce();
  });

  it('leaves focus that is elsewhere where it is', async () => {
    const button = mount(SearchButton, { attachTo: document.body }).get<HTMLElement>('nldd-button').element;
    const other = document.body.appendChild(document.createElement('input'));
    const focus = vi.spyOn(button, 'focus');
    overlay.open();
    await flushPromises();
    other.focus();
    overlay.close();
    await flushPromises();
    expect(focus).not.toHaveBeenCalled();
  });
});
