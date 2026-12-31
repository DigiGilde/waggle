import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ImageLightbox from './ImageLightbox.vue';

function dispatchKey(key: string) {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

describe('ImageLightbox', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders only the close button when no position is given', () => {
    const wrapper = mount(ImageLightbox, {
      props: { src: '/x', onClose: vi.fn() },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    });
    expect(wrapper.find('[accessible-label="Sluiten"]').exists()).toBe(true);
    expect(wrapper.find('[accessible-label="Vorige afbeelding"]').exists()).toBe(false);
    expect(wrapper.find('[accessible-label="Volgende afbeelding"]').exists()).toBe(false);
    expect(wrapper.text()).not.toMatch(/\/\s*\d/);
    wrapper.unmount();
  });

  it('renders counter and nav buttons when total > 1', () => {
    const wrapper = mount(ImageLightbox, {
      props: {
        src: '/x',
        position: { index: 2, total: 7 },
        onPrev: vi.fn(),
        onNext: vi.fn(),
        onClose: vi.fn(),
      },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    });
    expect(wrapper.find('[accessible-label="Vorige afbeelding"]').exists()).toBe(true);
    expect(wrapper.find('[accessible-label="Volgende afbeelding"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('3 / 7');
    wrapper.unmount();
  });

  it('hides nav UI when total is 1 even with handlers', () => {
    const wrapper = mount(ImageLightbox, {
      props: {
        src: '/x',
        position: { index: 0, total: 1 },
        onPrev: vi.fn(),
        onNext: vi.fn(),
        onClose: vi.fn(),
      },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    });
    expect(wrapper.find('[accessible-label="Vorige afbeelding"]').exists()).toBe(false);
    expect(wrapper.find('[accessible-label="Volgende afbeelding"]').exists()).toBe(false);
    expect(wrapper.text()).not.toMatch(/0\s*\/\s*1/);
    wrapper.unmount();
  });

  it('ArrowRight calls onNext when handler present', () => {
    const onNext = vi.fn();
    const wrapper = mount(ImageLightbox, {
      props: {
        src: '/x',
        position: { index: 0, total: 3 },
        onNext,
        onPrev: vi.fn(),
        onClose: vi.fn(),
      },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    });
    dispatchKey('ArrowRight');
    expect(onNext).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('ArrowLeft calls onPrev when handler present', () => {
    const onPrev = vi.fn();
    const wrapper = mount(ImageLightbox, {
      props: {
        src: '/x',
        position: { index: 0, total: 3 },
        onPrev,
        onNext: vi.fn(),
        onClose: vi.fn(),
      },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    });
    dispatchKey('ArrowLeft');
    expect(onPrev).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('ArrowRight is a no-op without onNext handler', () => {
    const wrapper = mount(ImageLightbox, {
      props: { src: '/x', onClose: vi.fn() },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    });
    dispatchKey('ArrowRight');
    expect(wrapper.exists()).toBe(true);
    wrapper.unmount();
  });

  it('ArrowLeft is a no-op without onPrev handler', () => {
    const wrapper = mount(ImageLightbox, {
      props: { src: '/x', onClose: vi.fn() },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    });
    dispatchKey('ArrowLeft');
    expect(wrapper.exists()).toBe(true);
    wrapper.unmount();
  });

  it('ArrowRight is swallowed even without handler (no leak to parent)', () => {
    const parentHandler = vi.fn();
    document.addEventListener('keydown', parentHandler);
    try {
      const wrapper = mount(ImageLightbox, {
        props: { src: '/x', onClose: vi.fn() },
        attachTo: document.body,
      global: { stubs: { teleport: true } },
      });
      dispatchKey('ArrowRight');
      expect(parentHandler).not.toHaveBeenCalled();
      wrapper.unmount();
    } finally {
      document.removeEventListener('keydown', parentHandler);
    }
  });

  it('Escape calls onClose (regression)', () => {
    const onClose = vi.fn();
    const wrapper = mount(ImageLightbox, {
      props: { src: '/x', onClose },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    });
    dispatchKey('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('clicking the next button calls onNext', async () => {
    const onNext = vi.fn();
    const wrapper = mount(ImageLightbox, {
      props: {
        src: '/x',
        position: { index: 0, total: 3 },
        onNext,
        onPrev: vi.fn(),
        onClose: vi.fn(),
      },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    });
    await wrapper.find('[accessible-label="Volgende afbeelding"]').trigger('click');
    expect(onNext).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
});
