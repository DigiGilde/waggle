import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';

import { isOverlayOpen, overlayHost } from '../stores/overlayHost';

import Modal from './Modal.vue';

type WindowStub = HTMLElement & { open: boolean; hide: () => void };

// Modal registers itself in a module-level stack, so a wrapper left mounted
// leaks into the next test.
const mounted: { unmount: () => void }[] = [];

function mountModal(props: Record<string, unknown> = {}) {
  const w = mount(Modal, {
    props: { title: 'Titel', ...props },
    slots: { default: '<p class="content">Inhoud</p>' },
    attachTo: document.body,
  });
  mounted.push(w);
  return w;
}

// The real behaviour under test lives in nldd-window: Escape, the backdrop
// click and the top-layer stacking are the browser's, verified in Playwright.
// What Vue owns is the shell around it - the label, the width preset, the
// close plumbing and the overlay-host registration.
describe('Modal', () => {
  afterEach(() => {
    while (mounted.length) mounted.pop()!.unmount();
    document.body.innerHTML = '';
  });

  it('renders the slot content in an nldd-window named after the title', () => {
    const w = mountModal();
    const win = w.get('nldd-window');
    expect(win.attributes('accessible-label')).toBe('Titel');
    expect(w.find('.content').exists()).toBe(true);
  });

  it('prefers an explicit accessibleLabel over the title', () => {
    const w = mountModal({ title: undefined, accessibleLabel: 'Kaartdetails' });
    expect(w.get('nldd-window').attributes('accessible-label')).toBe('Kaartdetails');
  });

  it.each([
    ['sm', 'min(30rem, 92vw)'],
    ['md', 'min(52rem, 94vw)'],
    ['lg', 'var(--content-max-width)'],
  ])('maps size %s to a width', (size, width) => {
    const w = mountModal({ size });
    expect(w.get('nldd-window').attributes('width')).toBe(width);
  });

  it('opens the window on mount', async () => {
    const w = mountModal();
    await w.vm.$nextTick();
    expect((w.get('nldd-window').element as WindowStub).open).toBe(true);
  });

  it('emits close when the window closes', async () => {
    const w = mountModal();
    await w.vm.$nextTick();
    (w.get('nldd-window').element as WindowStub).hide();
    expect(w.emitted('close')).toHaveLength(1);
  });

  it('has a small close button unless a consumer asks for md', () => {
    expect(mountModal().get('nldd-icon-button').attributes('size')).toBe('sm');
    expect(mountModal({ closeSize: 'md' }).get('nldd-icon-button').attributes('size')).toBe('md');
  });

  it('closes the window when the close button is pressed', async () => {
    const w = mountModal();
    await w.vm.$nextTick();
    await w.get('nldd-icon-button').trigger('click');
    expect(w.emitted('close')).toHaveLength(1);
  });

  it('keeps a cancelled file picker in the slotted content away from the window', () => {
    const w = mountModal();
    let reached = 0;
    w.get('nldd-window').element.addEventListener('cancel', () => reached++);
    w.get('.content').element.dispatchEvent(new Event('cancel', { bubbles: true }));
    expect(reached).toBe(0);
  });

  it('ignores a close event bubbling out of the slotted content', async () => {
    const w = mountModal();
    await w.vm.$nextTick();
    w.get('.content').element
      .dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    expect(w.emitted('close')).toBeUndefined();
  });

  it('is the overlay host while open, and body again once closed', async () => {
    expect(overlayHost.value).toBe('body');
    const w = mountModal();
    await w.vm.$nextTick();
    expect(overlayHost.value).toBe(w.get('nldd-window').element);
    expect(isOverlayOpen()).toBe(true);
    w.unmount();
    expect(overlayHost.value).toBe('body');
  });
});
