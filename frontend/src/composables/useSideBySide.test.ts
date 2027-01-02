import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick, useTemplateRef } from 'vue';

import { useSideBySide } from './useSideBySide';

const MIN_WIDTH = 900;

let resize: (width: number) => void;
let panes: ReturnType<typeof mountPanes>;
const observe = vi.fn();
const disconnect = vi.fn();

const Panes = defineComponent({
  setup() {
    const el = useTemplateRef<HTMLElement>('el');
    return { sideBySide: useSideBySide(el, MIN_WIDTH) };
  },
  template: '<div ref="el"><div class="pane"><p v-for="n in 3" :key="n">{{ sideBySide }}</p></div></div>',
});

function mountPanes() {
  return mount(Panes, { attachTo: document.body });
}

const isSideBySide = () => panes.get('p').text() === 'true';

function windowOf(width: number): void {
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width);
}

enableAutoUnmount(afterEach);

describe('useSideBySide', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
        resize = (width) => callback([{ contentRect: { width } }]);
      }
      observe = observe;
      unobserve = vi.fn();
      disconnect = disconnect;
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([[MIN_WIDTH, true], [MIN_WIDTH - 1, false]])(
    'starts from the width of the window (%i)',
    (width, expected) => {
      windowOf(width);
      panes = mountPanes();
      expect(isSideBySide()).toBe(expected);
    },
  );

  it('follows the width of the split view', async () => {
    windowOf(1440);
    panes = mountPanes();
    await nextTick();
    expect(observe).toHaveBeenCalledExactlyOnceWith(panes.element);

    resize(MIN_WIDTH - 1);
    await nextTick();
    expect(isSideBySide()).toBe(false);
    resize(MIN_WIDTH);
    await nextTick();
    expect(isSideBySide()).toBe(true);
  });

  it('stops watching when the page goes', () => {
    windowOf(1440);
    panes = mountPanes();
    panes.unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  describe('what the reader was looking at', () => {
    const scrollIntoView = vi.fn();
    const broughtBack = () => scrollIntoView.mock.contexts;

    /** Three rows of 200px in a pane of 600, and the element at each height. */
    async function reading(at: (y: number, rows: Element[]) => Element | null, paneBottom = 600) {
      windowOf(700);
      panes = mountPanes();
      await nextTick();
      const box = (el: Element, top: number, bottom: number) => {
        el.getBoundingClientRect = () => ({ left: 0, right: 400, top, bottom }) as DOMRect;
      };
      const rows = panes.findAll('p').map((p) => p.element);
      rows.forEach((row, i) => box(row, i * 200, i * 200 + 200));
      box(panes.element, -200, 600);
      box(panes.get('.pane').element, 0, paneBottom);
      document.elementFromPoint = (_x, y) => at(y, rows);
      return rows;
    }

    async function resizeTo(width: number) {
      windowOf(width);
      window.dispatchEvent(new Event('resize'));
      resize(width);
      await nextTick();
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    }

    const rowAt = (y: number, rows: Element[]) => rows[Math.floor(y / 200)] ?? null;

    beforeEach(() => {
      scrollIntoView.mockClear();
      vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(scrollIntoView);
    });

    it('comes back into view when the panes change places', async () => {
      const rows = await reading(rowAt);
      await resizeTo(MIN_WIDTH);
      expect(broughtBack()).toEqual([rows[1]]);
    });

    it('is the next row when the middle falls between two', async () => {
      const rows = await reading((y, all) => (y < 400 ? panes.get('.pane').element : rowAt(y, all)));
      panes.get('.pane').element.getBoundingClientRect = () => ({ left: 0, right: 400, top: -200, bottom: 600 }) as DOMRect;
      await resizeTo(MIN_WIDTH);
      expect(broughtBack()).toEqual([rows[2]]);
    });

    it('stays where it is as long as the panes do', async () => {
      await reading(rowAt);
      await resizeTo(MIN_WIDTH - 1);
      expect(broughtBack()).toEqual([]);
    });

    it('is nothing in a pane that is not in view', async () => {
      await reading(rowAt, 0);
      await resizeTo(MIN_WIDTH);
      expect(broughtBack()).toEqual([]);
    });
  });
});
