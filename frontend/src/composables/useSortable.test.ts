import { describe, it, expect } from 'vitest';
import { useSortable, useSectionDnd } from './useSortable';
import { isRef } from "vue";

describe('useSectionDnd', () => {
  // Regression: the floating drag-overlay in SortableSection was a
  // position:fixed element teleported to <body>, which made iOS Safari
  // jump the document on drag-start. It was driven by `pointer`. The
  // overlay is removed (in-flow transform-lift instead); `pointer` must
  // no longer be exposed so the fixed overlay cannot be re-introduced.
  it('does not expose `pointer` (no fixed drag-overlay)', () => {
    const dnd = useSectionDnd({
      getOrder: () => ['a', 'b'],
      onReorder: () => {},
      onOrderChange: () => {},
    });
    expect('pointer' in dnd).toBe(false);
    expect('activeId' in dnd).toBe(true);
    expect('onPointerDown' in dnd).toBe(true);
  });

  describe('moveItem', () => {
    it('shifts an item one position and reports success', () => {
      const order = ['a', 'b', 'c'];
      const seen: string[][] = [];
      const dnd = useSectionDnd({
        getOrder: () => order,
        onReorder: () => {},
        onOrderChange: (next) => seen.push(next),
      });

      expect(dnd.moveItem('a', 1)).toBe(true);
      expect(seen.at(-1)).toEqual(['b', 'a', 'c']);
    });

    it('refuses to move past either edge', () => {
      const dnd = useSectionDnd({
        getOrder: () => ['a', 'b'],
        onReorder: () => {},
        onOrderChange: () => {},
      });

      expect(dnd.moveItem('a', -1)).toBe(false);
      expect(dnd.moveItem('b', 1)).toBe(false);
    });

    it('reports failure for an id not in the order', () => {
      const dnd = useSectionDnd({
        getOrder: () => ['a', 'b'],
        onReorder: () => {},
        onOrderChange: () => {},
      });

      expect(dnd.moveItem('missing', 1)).toBe(false);
    });
  });
});

describe('useSortable composable', () => {
  it('returns the expected shape', () => {
    const result = useSortable({ id: 'item-1' });

    expect(isRef(result.elRef)).toBe(true);
    expect(isRef(result.isDragging)).toBe(true);
    expect(isRef(result.transform)).toBe(true);
    expect(isRef(result.transformStyle)).toBe(true);
    expect(isRef(result.attributes)).toBe(true);
    expect(typeof result.listeners.pointerdown).toBe('function');
    expect(typeof result.listeners.keydown).toBe('function');
  });

  it('starts with isDragging=false and transform=null', () => {
    const { isDragging, transform } = useSortable({ id: 'item-1' });
    expect(isDragging.value).toBe(false);
    expect(transform.value).toBeNull();
  });

  it('transformStyle is empty when transform is null', () => {
    const { transformStyle } = useSortable({ id: 'item-1' });
    expect(transformStyle.value).toEqual({});
  });

  it('transformStyle reflects translate3d when transform is set', () => {
    const { transform, transformStyle } = useSortable({ id: 'item-1' });
    transform.value = { x: 10, y: 20 };
    expect(transformStyle.value).toEqual({ transform: 'translate3d(10px, 20px, 0)' });
  });

  it('attributes include aria-disabled=false when not disabled', () => {
    const { attributes } = useSortable({ id: 'item-1' });
    expect(attributes.value['aria-disabled']).toBe(false);
    expect(attributes.value.tabindex).toBe(0);
  });

  it('attributes include aria-disabled and tabindex=-1 when disabled', () => {
    const { attributes } = useSortable({ id: 'item-1', disabled: true });
    expect(attributes.value['aria-disabled']).toBe(true);
    expect(attributes.value.tabindex).toBe(-1);
  });

  it('pointerdown listener is a no-op when disabled', () => {
    const { listeners, isDragging } = useSortable({ id: 'item-1', disabled: true });
    // Should not throw
    listeners.pointerdown(new PointerEvent('pointerdown'));
    expect(isDragging.value).toBe(false);
  });
});
