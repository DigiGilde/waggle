import { afterEach, describe, expect, it } from 'vitest';

import { centerInScrollport, holdPosition, mainScroller, pageScroller, pageView, scrollParent } from './scrollport';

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

describe('holdPosition', () => {
  /** An element whose box moves with the scrollport, as in a browser. */
  function scrolled(port: HTMLElement, layoutTop: () => number): HTMLElement {
    const el = box('li');
    el.getBoundingClientRect = () => ({ top: layoutTop() - port.scrollTop, height: 0 }) as DOMRect;
    return el;
  }

  it('scrolls the scrollport by as far as the element was pushed down', () => {
    const port = box('div', { overflowY: 'auto', scrollHeight: 2000, clientHeight: 700 });
    let top = 300;
    const anchor = scrolled(port, () => top);
    port.append(anchor);
    document.body.append(port);

    const restore = holdPosition(() => anchor);
    top = 750;
    restore();

    expect(port.scrollTop).toBe(450);
  });

  it('measures the element find returns now, not the one it returned first', () => {
    const port = box('div', { overflowY: 'auto', scrollHeight: 2000, clientHeight: 700 });
    let anchor = scrolled(port, () => 300);
    port.append(anchor);
    document.body.append(port);

    const restore = holdPosition(() => anchor);
    anchor = scrolled(port, () => 500);
    port.replaceChildren(anchor);
    restore();

    expect(port.scrollTop).toBe(200);
  });

  it('keeps holding while the content above goes on growing', async () => {
    const port = box('div', { overflowY: 'auto', scrollHeight: 2000, clientHeight: 700 });
    let top = 300;
    const anchor = scrolled(port, () => top);
    port.append(anchor);
    document.body.append(port);

    const restore = holdPosition(() => anchor);
    top = 500;
    restore();
    top = 560;
    await frame();

    expect(port.scrollTop).toBe(260);
  });

  it('scrolls the pane of the page when nothing around the element scrolls', () => {
    const pane = box('div');
    const page = Object.assign(document.createElement('nldd-page'), { scrollTarget: pane });
    let top = 300;
    const anchor = scrolled(pane, () => top);
    page.append(anchor);
    document.body.append(page);

    const restore = holdPosition(() => anchor);
    top = 750;
    restore();

    expect(pane.scrollTop).toBe(450);
  });
});

describe('pageScroller', () => {
  it('is what the page around the element says scrolls', () => {
    const pane = box('div');
    const page = Object.assign(document.createElement('nldd-page'), { scrollTarget: pane });
    const el = document.createElement('p');
    page.append(el);
    expect(pageScroller(el)).toBe(pane);
  });

  it('is the document for a page that says nothing, and without a page', () => {
    const page = document.createElement('nldd-page');
    const el = document.createElement('p');
    page.append(el);
    expect(pageScroller(el)).toBe(document.documentElement);
    expect(pageScroller(document.createElement('p'))).toBe(document.documentElement);
    expect(pageScroller(null)).toBe(document.documentElement);
  });
});

describe('mainScroller', () => {
  it('is what scrolls the main page, not the panel beside it', () => {
    const pane = box('div');
    const panel = Object.assign(document.createElement('nldd-page'), { scrollTarget: box('div') });
    const page = Object.assign(document.createElement('nldd-page'), { scrollTarget: pane });
    page.setAttribute('landmarks', 'page');
    document.body.append(panel, page);
    expect(mainScroller()).toBe(pane);
  });

  it('is the document on a page outside the menu', () => {
    expect(mainScroller()).toBe(document.documentElement);
  });
});

describe('pageView', () => {
  it('starts below the bar of the page', () => {
    const page = document.createElement('nldd-page');
    const bar = document.createElement('div');
    bar.slot = 'header';
    bar.getBoundingClientRect = () => ({ bottom: 74 }) as DOMRect;
    const el = document.createElement('p');
    page.append(bar, el);
    expect(pageView(el)).toEqual({ top: 74, bottom: window.innerHeight });
  });

  it('is the whole window without a bar', () => {
    expect(pageView(document.createElement('p'))).toEqual({ top: 0, bottom: window.innerHeight });
  });

  it('ends where its pane does, which can still be on its way in from below', () => {
    const pane = document.createElement('div');
    pane.getBoundingClientRect = () => ({ bottom: 1600 }) as DOMRect;
    const page = Object.assign(document.createElement('nldd-page'), { scrollTarget: pane });
    const el = document.createElement('p');
    page.append(el);
    expect(pageView(el).bottom).toBe(1600);
  });
});
