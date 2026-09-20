import { effectScope } from 'vue';
import { describe, it, expect, afterEach, vi } from 'vitest';

import { useSeenMessages, type SeenMessages } from './useSeenMessages';

// happy-dom has no IntersectionObserver, and it would not lay anything out
// anyway: the stub hands the callback back so the test drives the geometry.
interface Stub {
  callback: IntersectionObserverCallback;
  observed: Element[];
  unobserved: Element[];
  disconnected: number;
}

let stub: Stub;

function installObserver(): void {
  stub = { callback: () => {}, observed: [], unobserved: [], disconnected: 0 };
  class FakeObserver {
    constructor(cb: IntersectionObserverCallback) {
      stub.callback = cb;
    }
    observe(el: Element) {
      stub.observed.push(el);
    }
    unobserve(el: Element) {
      stub.unobserved.push(el);
    }
    disconnect() {
      stub.disconnected += 1;
    }
    takeRecords() {
      return [];
    }
  }
  vi.stubGlobal('IntersectionObserver', FakeObserver);
}

/** One entry with a real bottom edge: `bottom` is the element's, 800 the
 *  viewport's. `isIntersecting` false is the element that is off screen
 *  entirely - above it as well as below it. */
function entry(
  target: Element,
  bottom: number,
  isIntersecting = true,
): IntersectionObserverEntry {
  return {
    target,
    boundingClientRect: { bottom } as DOMRectReadOnly,
    rootBounds: { bottom: 800, top: 0 } as DOMRectReadOnly,
    intersectionRatio: isIntersecting ? 1 : 0,
    intersectionRect: {} as DOMRectReadOnly,
    isIntersecting,
    time: 0,
  };
}

function withScope(ids: string[], body: (seen: SeenMessages, els: HTMLElement[]) => void) {
  const scope = effectScope();
  scope.run(() => {
    const seen = useSeenMessages();
    const els = ids.map((id) => {
      const el = document.createElement('li');
      seen.observe(el, id);
      return el;
    });
    body(seen, els);
  });
  return scope;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useSeenMessages', () => {
  it('has seen nothing before any message passed the viewport', () => {
    installObserver();
    withScope(['p1', 'p2'], (seen) => {
      expect(seen.seen.value.size).toBe(0);
    }).stop();
  });

  it('does not count a message whose bottom edge is still below the fold', () => {
    installObserver();
    withScope(['p1', 'p2'], (seen, els) => {
      stub.callback([entry(els[0]!, 400)], {} as IntersectionObserver);
      // Bottom at 900 against a viewport bottom of 800: half on screen.
      stub.callback([entry(els[1]!, 900)], {} as IntersectionObserver);
      expect(seen.seen.value.has('p1')).toBe(true);
      expect(seen.seen.value.has('p2')).toBe(false);
    }).stop();
  });

  // IntersectionObserver reports every newly observed target once, whether or
  // not it is on screen. A message rendered above the viewport - what a refetch
  // appends while the user is scrolled down - arrives with its bottom edge
  // already past the fold, which is what "seen" is measured by.
  it('does not count a message that was never on screen', () => {
    installObserver();
    withScope(['p1', 'p2'], (seen, els) => {
      stub.callback([entry(els[0]!, -200, false)], {} as IntersectionObserver);
      expect(seen.seen.value.size).toBe(0);
      expect(seen.seen.value.has('p1')).toBe(false);
    }).stop();
  });

  it('keeps a message seen after it scrolls off the top', () => {
    installObserver();
    withScope(['p1'], (seen, els) => {
      stub.callback([entry(els[0]!, 300)], {} as IntersectionObserver);
      stub.callback([entry(els[0]!, -200, false)], {} as IntersectionObserver);
      expect(seen.seen.value.has('p1')).toBe(true);
    }).stop();
  });

  it('ignores an entry with no rootBounds', () => {
    installObserver();
    withScope(['p1'], (seen, els) => {
      const e = { ...entry(els[0]!, 100), rootBounds: null } as IntersectionObserverEntry;
      stub.callback([e], {} as IntersectionObserver);
      expect(seen.seen.value.size).toBe(0);
    }).stop();
  });

  it('unobserves a row that unmounts and keeps what it already saw', () => {
    installObserver();
    withScope(['p1', 'p2'], (seen, els) => {
      stub.callback([entry(els[0]!, 100)], {} as IntersectionObserver);
      seen.observe(null, 'p1');
      expect(stub.unobserved).toContain(els[0]);
      expect(seen.seen.value.has('p1')).toBe(true);
    }).stop();
  });

  it('disconnects when the scope is disposed', () => {
    installObserver();
    const scope = withScope(['p1'], () => {});
    expect(stub.disconnected).toBe(0);
    scope.stop();
    expect(stub.disconnected).toBe(1);
  });

  it('is inert when the browser has no IntersectionObserver', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const scope = effectScope();
    scope.run(() => {
      const seen = useSeenMessages();
      seen.observe(document.createElement('li'), 'p1');
      expect(seen.seen.value.size).toBe(0);
    });
    scope.stop();
  });
});
