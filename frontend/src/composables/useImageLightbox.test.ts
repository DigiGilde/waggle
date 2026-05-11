import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { defineComponent, nextTick } from 'vue';

import { useImageLightbox } from './useImageLightbox';

function mountHook() {
  let result: ReturnType<typeof useImageLightbox> | undefined;
  const Comp = defineComponent({
    setup() {
      result = useImageLightbox();
      return result;
    },
    template: '<div />',
  });
  mount(Comp);
  return result!;
}

describe('useImageLightbox', () => {
  it('starts closed with no current image', () => {
    const lb = mountHook();
    expect(lb.isOpen.value).toBe(false);
    expect(lb.currentImage.value).toBeNull();
    expect(lb.position.value).toBeNull();
  });

  it('openImages([], _) is a no-op', () => {
    const lb = mountHook();
    lb.openImages([], 0);
    expect(lb.isOpen.value).toBe(false);
  });

  it('openImages with startIndex sets current and position', () => {
    const lb = mountHook();
    const imgs = [
      { src: 'a', alt: 'A' },
      { src: 'b', alt: 'B' },
      { src: 'c', alt: 'C' },
    ];
    lb.openImages(imgs, 1);
    expect(lb.isOpen.value).toBe(true);
    expect(lb.currentImage.value).toEqual({ src: 'b', alt: 'B' });
    expect(lb.position.value).toEqual({ index: 1, total: 3 });
  });

  it('openImages clamps out-of-range startIndex', () => {
    const lb = mountHook();
    lb.openImages([{ src: 'a' }, { src: 'b' }], 99);
    expect(lb.position.value).toEqual({ index: 1, total: 2 });
    lb.openImages([{ src: 'a' }, { src: 'b' }], -5);
    expect(lb.position.value).toEqual({ index: 0, total: 2 });
  });

  it('next() advances and wraps from last to first', () => {
    const lb = mountHook();
    lb.openImages([{ src: 'a' }, { src: 'b' }, { src: 'c' }], 1);
    lb.next();
    expect(lb.position.value?.index).toBe(2);
    lb.next();
    expect(lb.position.value?.index).toBe(0);
  });

  it('prev() retreats and wraps from first to last', () => {
    const lb = mountHook();
    lb.openImages([{ src: 'a' }, { src: 'b' }, { src: 'c' }], 1);
    lb.prev();
    expect(lb.position.value?.index).toBe(0);
    lb.prev();
    expect(lb.position.value?.index).toBe(2);
  });

  it('next/prev are no-ops with one image', () => {
    const lb = mountHook();
    lb.openImages([{ src: 'a' }], 0);
    lb.next();
    expect(lb.position.value?.index).toBe(0);
    lb.prev();
    expect(lb.position.value?.index).toBe(0);
  });

  it('openImage (legacy) wraps to single-image openImages', () => {
    const lb = mountHook();
    lb.openImage('s', 'a');
    expect(lb.currentImage.value).toEqual({ src: 's', alt: 'a' });
    expect(lb.position.value).toEqual({ index: 0, total: 1 });
  });

  it('close() resets state', async () => {
    const lb = mountHook();
    lb.openImages([{ src: 'a' }], 0);
    lb.close();
    await nextTick();
    expect(lb.isOpen.value).toBe(false);
    expect(lb.currentImage.value).toBeNull();
    expect(lb.position.value).toBeNull();
  });
});
