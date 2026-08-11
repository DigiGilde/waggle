import { afterEach, describe, expect, it } from 'vitest';

import { centerInScrollport, scrollParent } from './scrollport';

/** happy-dom has no layout, so scrollHeight/clientHeight are defined by hand. */
function box(
  tag: string,
  over: { overflowY?: string; scrollHeight?: number; clientHeight?: number; rectTop?: number } = {},
): HTMLElement {
  const el = document.createElement(tag);
  if (over.overflowY) el.style.overflowY = over.overflowY;
  Object.defineProperty(el, 'scrollHeight', { value: over.scrollHeight ?? 0, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: over.clientHeight ?? 0, configurable: true });
  if (over.rectTop !== undefined) {
    el.getBoundingClientRect = () => ({ top: over.rectTop, height: 0 }) as DOMRect;
  }
  return el;
}

/** A scrollport that clamps scrollTop the way a browser does. */
function clampingBox(over: { scrollHeight: number; clientHeight: number; rectTop: number }): HTMLElement {
  const el = box('div', { overflowY: 'auto', ...over });
  let top = 0;
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = Math.max(0, Math.min(v, el.scrollHeight - el.clientHeight));
    },
  });
  return el;
}

function grow(el: HTMLElement, scrollHeight: number): void {
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true });
}

function frame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('scrollParent', () => {
  it('returns the first ancestor that both may scroll and has overflow', () => {
    const outer = box('div', { overflowY: 'auto', scrollHeight: 2000, clientHeight: 700 });
    // Same overflow, but nothing to scroll: not a scrollport.
    const middle = box('div', { overflowY: 'auto', scrollHeight: 300, clientHeight: 300 });
    const child = box('li');
    outer.append(middle);
    middle.append(child);
    document.body.append(outer);

    expect(scrollParent(child)).toBe(outer);
  });

  it('returns the element itself when that is what scrolls', () => {
    const el = box('div', { overflowY: 'scroll', scrollHeight: 2000, clientHeight: 700 });
    document.body.append(el);

    expect(scrollParent(el)).toBe(el);
  });

  it('returns null when nothing in the chain scrolls', () => {
    const child = box('li');
    document.body.append(child);

    expect(scrollParent(child)).toBeNull();
  });
});

describe('centerInScrollport', () => {
  it('centres the anchor by moving only the scrollport', () => {
    const port = box('div', { overflowY: 'auto', scrollHeight: 2000, clientHeight: 700, rectTop: 100 });
    const anchor = box('li');
    anchor.getBoundingClientRect = () => ({ top: 1000, height: 100 }) as DOMRect;
    port.append(anchor);
    document.body.append(port);
    port.scrollTop = 50;

    centerInScrollport(anchor);

    // 50 + (1000 - 100) - (700 - 100) / 2
    expect(port.scrollTop).toBe(650);
  });

  it('does nothing when there is no scrollport', () => {
    const anchor = box('li');
    document.body.append(anchor);

    expect(() => centerInScrollport(anchor)).not.toThrow();
  });

  // Measured on the built app: one frame before the panel's messages land, the
  // modal body is exactly as tall as its content. Requiring overflow there means
  // never centring at all, because nothing asks a second time.
  it('centres on a scrollport that does not overflow yet', async () => {
    const port = clampingBox({ scrollHeight: 700, clientHeight: 700, rectTop: 100 });
    const anchor = box('li');
    anchor.getBoundingClientRect = () => ({ top: 1000, height: 100 }) as DOMRect;
    port.append(anchor);
    document.body.append(port);

    centerInScrollport(anchor);
    expect(port.scrollTop).toBe(0); // clamped: nothing to scroll yet

    grow(port, 2000);
    await frame();

    expect(port.scrollTop).toBe(600);
  });

  it('stops re-asserting once the write lands', async () => {
    const port = clampingBox({ scrollHeight: 2000, clientHeight: 700, rectTop: 100 });
    const anchor = box('li');
    anchor.getBoundingClientRect = () => ({ top: 1000, height: 100 }) as DOMRect;
    port.append(anchor);
    document.body.append(port);

    centerInScrollport(anchor);
    expect(port.scrollTop).toBe(600);

    await frame();
    await frame();

    // A second pass would add the same 600 again, because the stubbed rects do
    // not move with the scroll.
    expect(port.scrollTop).toBe(600);
  });
});
