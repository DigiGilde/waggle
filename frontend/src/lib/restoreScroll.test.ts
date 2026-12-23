import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { whenTallEnough } from './restoreScroll';

const VIEWPORT = 800;

describe('whenTallEnough', () => {
  let frames: FrameRequestCallback[];
  let pageHeight: number;
  let scrollTo: ReturnType<typeof vi.fn>;
  let current: boolean;

  /** `done` once the wait is over, `again` for what it resolved with. */
  interface Wait {
    done: boolean;
    again?: boolean;
  }

  /** Draws one frame at the given page height and says whether the wait is over. */
  async function frame(height: number, wait: Wait): Promise<boolean> {
    pageHeight = height;
    frames.shift()?.(0);
    await Promise.resolve();
    await Promise.resolve();
    return wait.done;
  }

  function start(top: number): Wait {
    const wait: Wait = { done: false };
    void whenTallEnough({ left: 0, top }, () => current).then((again) => {
      wait.done = true;
      wait.again = again;
    });
    return wait;
  }

  beforeEach(() => {
    frames = [];
    pageHeight = VIEWPORT;
    current = true;
    scrollTo = vi.fn();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal('scrollTo', scrollTo);
    vi.stubGlobal('innerHeight', VIEWPORT);
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(() => pageHeight);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('follows the page until it reaches the position, then waits until it stops growing', async () => {
    const wait = start(1200);

    // The route is there, its rows are not: the browser clamps this one.
    expect(await frame(VIEWPORT + 24, wait)).toBe(false);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ left: 0, top: 1200 });

    expect(await frame(2400, wait)).toBe(false);
    expect(scrollTo).toHaveBeenCalledTimes(2);

    // Still settling: a changed height starts the count again.
    expect(await frame(2400, wait)).toBe(false);
    expect(await frame(2380, wait)).toBe(false);
    expect(await frame(2380, wait)).toBe(false);
    expect(await frame(2380, wait)).toBe(false);
    expect(await frame(2380, wait)).toBe(true);
    // Reached once is enough: the caller scrolls for what shifted since.
    expect(scrollTo).toHaveBeenCalledTimes(2);
    expect(wait.again).toBe(true);
  });

  it('counts a page that reaches the position exactly', async () => {
    const wait = start(1200);
    await frame(VIEWPORT + 1200, wait);
    await frame(VIEWPORT + 1200, wait);
    expect(scrollTo).toHaveBeenCalledOnce();
  });

  it('keeps a page that stays shorter than it was left at its end, and gives up', async () => {
    const wait = start(5000);
    for (let i = 0; i < 29; i++) expect(await frame(2400, wait)).toBe(false);
    expect(scrollTo).toHaveBeenCalledTimes(29);
    expect(await frame(2400, wait)).toBe(true);
    expect(scrollTo).toHaveBeenCalledTimes(30);
    expect(wait.again).toBe(true);
    expect(frames).toHaveLength(0);
  });

  it('leaves the next page alone when the reader has gone on', async () => {
    const wait = start(1200);
    expect(await frame(VIEWPORT + 24, wait)).toBe(false);
    scrollTo.mockClear();

    // Another page by now, and tall enough for the position.
    current = false;
    expect(await frame(4000, wait)).toBe(true);
    expect(wait.again).toBe(false);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(frames).toHaveLength(0);
  });

  describe.each(['wheel', 'touchmove', 'keydown', 'pointerdown'])('once the reader moves the page (%s)', (type) => {
    it('stops before the position was reached', async () => {
      const wait = start(1200);
      expect(await frame(VIEWPORT + 24, wait)).toBe(false);
      scrollTo.mockClear();

      window.dispatchEvent(new Event(type));
      expect(await frame(4000, wait)).toBe(true);
      expect(wait.again).toBe(false);
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it('does not scroll again after the position was reached', async () => {
      const wait = start(1200);
      expect(await frame(2400, wait)).toBe(false);
      expect(scrollTo).toHaveBeenCalledOnce();

      window.dispatchEvent(new Event(type));
      expect(await frame(2400, wait)).toBe(true);
      expect(wait.again).toBe(false);
      expect(scrollTo).toHaveBeenCalledOnce();
    });
  });

  it('stops listening for the reader when it is over', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const wait = start(1200);
    for (let i = 0; i < 4; i++) await frame(2400, wait);
    expect(wait.done).toBe(true);

    expect(add.mock.calls.map(([type]) => type)).toEqual(['wheel', 'touchmove', 'keydown', 'pointerdown']);
    for (const [type, listener] of add.mock.calls) {
      expect(remove).toHaveBeenCalledWith(type, listener, { capture: true });
    }
  });
});
