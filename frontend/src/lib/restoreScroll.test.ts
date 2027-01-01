import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';

const { page } = vi.hoisted(() => ({
  page: { scrollHeight: 0, clientHeight: 800, scrollTop: 0, writes: [] as number[] },
}));
vi.mock('./scrollport', () => ({ mainScroller: () => page }));

const VIEWPORT = 800;

/** A page that clamps its position the way a browser does. */
function clampedPage(): void {
  let top = 0;
  page.writes = [];
  page.scrollHeight = VIEWPORT;
  Object.defineProperty(page, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      page.writes.push(v);
      top = Math.max(0, Math.min(v, page.scrollHeight - VIEWPORT));
    },
  });
}

/** The module keeps what it knows for as long as the page is loaded. */
async function loadPage() {
  vi.resetModules();
  const { rememberScroll, restoreScroll } = await import('./restoreScroll');
  const component = { template: '<div />' };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['/', '/a', '/dicht'].map((path) => ({ path, component })),
  });
  // Memory history keeps no state, and this reads the browser's.
  let position = 0;
  const entryAt = (to: number) => window.history.replaceState({ position: to }, '');
  entryAt(0);
  rememberScroll(router);
  await router.push('/');
  return {
    router,
    restoreScroll,
    async open(path: string) {
      entryAt(++position);
      await router.push(path);
    },
    async goTo(to: number, path: string) {
      entryAt((position = to));
      await router.push(path);
    },
  };
}

/** Leaves '/' at `top`, opens '/a' and comes back. */
async function leaveAndReturn(top: number) {
  const loaded = await loadPage();
  page.scrollHeight = top + VIEWPORT;
  page.scrollTop = top;
  await loaded.open('/a');
  await loaded.goTo(0, '/');
  clampedPage();
  return loaded;
}

beforeEach(() => {
  clampedPage();
  sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '');
});

describe('where a page was left', () => {
  it('is where the way back opens it', async () => {
    const { restoreScroll } = await leaveAndReturn(1200);
    page.scrollHeight = 4000;
    await restoreScroll(() => true);
    expect(page.scrollTop).toBe(1200);
  });

  it('survives a reload', async () => {
    await loadPage();
    page.scrollHeight = 4000;
    page.scrollTop = 900;
    window.dispatchEvent(new Event('pagehide'));

    const { restoreScroll } = await loadPage();
    page.scrollTop = 0;
    await restoreScroll(() => true);
    expect(page.scrollTop).toBe(900);
  });

  it('stays what it was when the reader is kept on the page', async () => {
    const { router, goTo, open, restoreScroll } = await loadPage();
    router.beforeEach((to) => to.path !== '/dicht');
    page.scrollHeight = 4000;
    page.scrollTop = 500;
    await open('/dicht');
    page.scrollTop = 700;
    await goTo(1, '/a');
    await goTo(0, '/');
    await restoreScroll(() => true);
    expect(page.scrollTop).toBe(700);
  });

  it('is the top when nothing can be stored or read', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const { restoreScroll } = await loadPage();
    expect(() => window.dispatchEvent(new Event('pagehide'))).not.toThrow();
    page.scrollHeight = 4000;
    page.scrollTop = 300;
    await restoreScroll(() => true);
    expect(page.scrollTop).toBe(0);
  });
});

describe('the card with focus', () => {
  const card = (id: string) => `<article data-card-id="${id}" tabindex="0"><button>Openen</button></article>`;
  afterEach(() => document.body.replaceChildren());

  it('has it again on the way back, also from a button in it', async () => {
    document.body.innerHTML = card('a') + card('b');
    document.querySelectorAll('button')[1].focus();
    const { restoreScroll } = await leaveAndReturn(0);
    // The list is drawn again.
    document.body.innerHTML = card('a') + card('b');
    await restoreScroll(() => true);
    expect(document.activeElement).toBe(document.querySelector('[data-card-id="b"]'));
  });

  it('is found by its row where a card has more of them', async () => {
    const row = (id: string) => `<div data-row-id="${id}" tabindex="-1"><button>Open kaart</button></div>`;
    document.body.innerHTML = row('a') + row('b');
    document.querySelectorAll('button')[1].focus();
    const { restoreScroll } = await leaveAndReturn(0);
    document.body.innerHTML = row('a') + row('b');
    await restoreScroll(() => true);
    expect(document.activeElement).toBe(document.querySelector('[data-row-id="b"]'));
  });

  it('leaves focus where it is when that card is gone, and when no card had it', async () => {
    document.body.innerHTML = card('a') + card('b');
    document.querySelector<HTMLElement>('[data-card-id="b"]')!.focus();
    const left = await leaveAndReturn(0);
    document.body.innerHTML = card('a');
    await left.restoreScroll(() => true);
    expect(document.activeElement).toBe(document.body);

    await left.open('/a');
    document.body.innerHTML = card('b');
    await left.goTo(0, '/');
    await left.restoreScroll(() => true);
    expect(document.activeElement).toBe(document.body);
  });

  it('does not have it while a tour points at it, which would count as that step done', async () => {
    document.body.innerHTML = card('a');
    document.querySelector<HTMLElement>('[data-card-id="a"]')!.focus();
    const { restoreScroll } = await leaveAndReturn(0);
    document.body.innerHTML = `<nldd-just-in-time-education active>${card('a')}</nldd-just-in-time-education>`;
    await restoreScroll(() => true);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('the way there', () => {
  let frames: FrameRequestCallback[];
  let current: boolean;

  /** Draws one frame at the given page height and says whether the wait is over. */
  async function frame(height: number, wait: { done: boolean }): Promise<boolean> {
    page.scrollHeight = height;
    frames.shift()?.(0);
    await Promise.resolve();
    await Promise.resolve();
    return wait.done;
  }

  async function start(top: number) {
    const { restoreScroll } = await leaveAndReturn(top);
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    const wait = { done: false };
    void restoreScroll(() => current).then(() => {
      wait.done = true;
    });
    return wait;
  }

  beforeEach(() => {
    current = true;
  });

  it('follows the page until it reaches the position, then waits until it stops growing', async () => {
    const wait = await start(1200);

    // The route is there, its rows are not: the browser clamps this one.
    expect(await frame(VIEWPORT + 24, wait)).toBe(false);
    expect(page.scrollTop).toBe(24);
    expect(await frame(2400, wait)).toBe(false);
    expect(page.scrollTop).toBe(1200);
    expect(page.writes).toHaveLength(2);

    // Still settling: a changed height starts the count again.
    expect(await frame(2400, wait)).toBe(false);
    expect(await frame(2380, wait)).toBe(false);
    expect(await frame(2380, wait)).toBe(false);
    expect(await frame(2380, wait)).toBe(false);
    expect(page.writes).toHaveLength(2);
    expect(await frame(2380, wait)).toBe(true);
    // Once more at the end, for what shifted since.
    expect(page.writes).toEqual([1200, 1200, 1200]);
  });

  it('counts a page that reaches the position exactly', async () => {
    const wait = await start(1200);
    await frame(VIEWPORT + 1200, wait);
    await frame(VIEWPORT + 1200, wait);
    expect(page.writes).toEqual([1200]);
  });

  it('keeps a page that stays shorter than it was left at its end, and gives up', async () => {
    const wait = await start(5000);
    for (let i = 0; i < 29; i++) expect(await frame(2400, wait)).toBe(false);
    expect(page.scrollTop).toBe(1600);
    expect(await frame(2400, wait)).toBe(true);
    expect(page.scrollTop).toBe(1600);
    expect(frames).toHaveLength(0);
  });

  it('leaves the next page alone when the reader has gone on', async () => {
    const wait = await start(1200);
    expect(await frame(VIEWPORT + 24, wait)).toBe(false);
    page.writes = [];

    // Another page by now, and tall enough for the position.
    current = false;
    expect(await frame(4000, wait)).toBe(true);
    expect(page.writes).toEqual([]);
    expect(frames).toHaveLength(0);
  });

  describe.each(['wheel', 'touchmove', 'keydown', 'pointerdown'])('once the reader moves the page (%s)', (type) => {
    it('stops before the position was reached', async () => {
      const wait = await start(1200);
      expect(await frame(VIEWPORT + 24, wait)).toBe(false);
      page.writes = [];

      window.dispatchEvent(new Event(type));
      expect(await frame(4000, wait)).toBe(true);
      expect(page.writes).toEqual([]);
    });

    it('does not scroll again after the position was reached', async () => {
      const wait = await start(1200);
      expect(await frame(2400, wait)).toBe(false);
      expect(page.writes).toEqual([1200]);

      window.dispatchEvent(new Event(type));
      expect(await frame(2400, wait)).toBe(true);
      expect(page.writes).toEqual([1200]);
    });
  });

  it('stops listening for the reader when it is over', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const types = ['wheel', 'touchmove', 'keydown', 'pointerdown'];
    const wait = await start(1200);
    for (let i = 0; i < 4; i++) await frame(2400, wait);
    expect(wait.done).toBe(true);

    const added = add.mock.calls.filter(([type]) => types.includes(type));
    expect(added.map(([type]) => type)).toEqual(types);
    for (const [type, listener] of added) {
      expect(remove).toHaveBeenCalledWith(type, listener, { capture: true });
    }
  });
});
