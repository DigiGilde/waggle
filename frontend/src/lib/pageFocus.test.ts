import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router';
import { defineComponent, nextTick, onMounted, useTemplateRef } from 'vue';

const pane = document.createElement('div');
const mainScroller = vi.hoisted(() => vi.fn());
vi.mock('./scrollport', () => ({ mainScroller }));

import { installPageFocus, PAGE_TITLE_ID } from './pageFocus';

const page = (path: string) => ({
  path,
  component: { template: `<div slot="main"><h1 id="${PAGE_TITLE_ID}">${path}</h1><button>Knop</button></div>` },
});
// As NLDD does it: a field that has not rendered yet waits, and gives up when
// something else took focus.
const WithField = defineComponent({
  setup() {
    const field = useTemplateRef<HTMLElement>('field');
    onMounted(async () => {
      const before = document.activeElement;
      for (let i = 0; i < 5; i++) await Promise.resolve();
      if (document.activeElement === before) field.value?.focus();
    });
  },
  template: `<div slot="main"><h1 id="${PAGE_TITLE_ID}">Zoeken</h1><input ref="field"></div>`,
});

enableAutoUnmount(afterEach);

describe('installPageFocus', () => {
  let router: Router;
  let open: (path: string) => Promise<void>;

  // One router: the key listener stays on the window.
  beforeAll(() => {
    router = createRouter({
      history: createMemoryHistory(),
      routes: [page('/'), page('/a'), page('/b'), { path: '/zoeken', component: WithField }, {
        path: '/kaal',
        component: { template: '<p>Zonder kop</p>' },
      }],
    });
    installPageFocus(router);
    open = async (path) => {
      await router.push(path);
      await nextTick();
      await new Promise((resolve) => setTimeout(resolve, 1));
    };
  });

  beforeEach(async () => {
    mainScroller.mockReturnValue(pane);
    await open('/');
    mount({ components: { RouterView }, template: '<nav slot="primary-sidebar"><a href="/a">A</a></nav><RouterView />' }, {
      attachTo: document.body,
      global: { plugins: [router] },
    });
    await nextTick();
    (document.activeElement as HTMLElement | null)?.blur();
  });

  const title = () => document.getElementById(PAGE_TITLE_ID);
  const press = (key: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key }));

  it('goes to the title of the page that was opened', async () => {
    await open('/a');
    expect(document.activeElement).toBe(title());
    expect(title()?.textContent).toBe('/a');
  });

  it('leaves the menu for it', async () => {
    document.querySelector<HTMLElement>('a')!.focus();
    await open('/a');
    expect(document.activeElement).toBe(title());
  });

  it('stays where the page put it', async () => {
    await open('/zoeken');
    expect(document.activeElement?.tagName).toBe('INPUT');
  });

  it('stays put when only the query changed', async () => {
    await open('/?q=x');
    expect(document.activeElement).toBe(document.body);
  });

  it('stays put on a page without a title', async () => {
    await open('/kaal');
    expect(document.activeElement).toBe(document.body);
    press('PageDown');
    expect(document.activeElement).toBe(document.body);
  });

  it.each(['PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp', ' '])('comes with the first scroll key (%s)', (key) => {
    press(key);
    expect(document.activeElement).toBe(title());
  });

  it('leaves the keys to a page that scrolls with the document', () => {
    mainScroller.mockReturnValue(document.documentElement);
    press('PageDown');
    expect(document.activeElement).toBe(document.body);
  });

  it('leaves the other keys and an element with focus alone', () => {
    press('a');
    expect(document.activeElement).toBe(document.body);
    const button = document.querySelector('button')!;
    button.focus();
    press('PageDown');
    expect(document.activeElement).toBe(button);
  });

  // The listener is gone after the first, so each has a listener of its own.
  it.each([
    ['pointed', () => window.dispatchEvent(new Event('pointerdown'))],
    ['tabbed', () => press('Tab')],
  ])('leaves a reader who has %s somewhere where they are', (_how, go) => {
    installPageFocus(router);
    go();
    press('PageDown');
    expect(document.activeElement).toBe(document.body);
  });
});
