import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';

import Modal from './Modal.vue';

function mountModal() {
  return mount(Modal, {
    props: { labelledby: 'heading-id' },
    slots: { default: '<p class="content">Inhoud</p>' },
    attachTo: document.body,
  });
}

describe('Modal', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders the slot content inside a labelled dialog', () => {
    const w = mountModal();
    const dialog = w.get('[role="dialog"]');
    expect(dialog.attributes('aria-modal')).toBe('true');
    expect(dialog.attributes('aria-labelledby')).toBe('heading-id');
    expect(w.find('.content').exists()).toBe(true);
  });

  it('emits close when the backdrop is clicked', async () => {
    const w = mountModal();
    // role="dialog" is on the panel; the backdrop is the outer overlay.
    await w.get('[data-testid="modal-backdrop"]').trigger('click');
    expect(w.emitted('close')).toHaveLength(1);
  });

  it('does not emit close when the panel itself is clicked', async () => {
    const w = mountModal();
    await w.get('[tabindex="-1"]').trigger('click');
    expect(w.emitted('close')).toBeUndefined();
  });

  it('emits close on Escape', async () => {
    const w = mountModal();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await w.vm.$nextTick();
    expect(w.emitted('close')).toHaveLength(1);
  });

  it('stops listening for Escape after unmount', async () => {
    const w = mountModal();
    w.unmount();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    // No error and no late emit: the handler was removed on unmount.
    expect(w.emitted('close')).toBeUndefined();
  });
});
