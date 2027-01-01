import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick, ref } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';

import { isOverlayOpen } from '../../stores/overlayHost';
import PanelSheet from './PanelSheet.vue';

const component = { template: '<i />' };
const isOpen = ref(false);
let router: Router;
let slowGuard: (() => Promise<void>) | undefined;

async function mountSheet() {
  await router.push('/een');
  mount({
    components: { PanelSheet },
    setup: () => ({ isOpen }),
    template: `<main>
      <h1 id="page-title">Pagina</h1>
      <button>Kanalen tonen</button>
      <PanelSheet v-model:open="isOpen" label="Kanalen"><p>Lijst</p></PanelSheet>
    </main>`,
  }, { attachTo: document.body, global: { plugins: [router] } });
}

const sheet = () => document.querySelector<HTMLElement>('body > nldd-sheet')!;
const isShown = () => sheet().hasAttribute('open');

async function setOpen(open: boolean) {
  isOpen.value = open;
  await flushPromises();
}

/** What NLDD says once it has slid away, whoever closed it. */
async function slideAway() {
  sheet().dispatchEvent(new CustomEvent('close'));
  await flushPromises();
}

enableAutoUnmount(afterEach);

describe('PanelSheet', () => {
  beforeEach(() => {
    isOpen.value = false;
    router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/een', component }, { path: '/twee', component }],
    });
    slowGuard = undefined;
    router.beforeEach(async () => slowGuard?.());
  });

  it('has its panels from just before it slides in until it has slid away', async () => {
    await mountSheet();
    expect(sheet().getAttribute('accessible-label')).toBe('Kanalen');
    expect(isShown()).toBe(false);
    expect(sheet().textContent).toBe('');

    isOpen.value = true;
    await nextTick();
    expect(sheet().textContent).toBe('Lijst');
    expect(isShown()).toBe(false);
    await flushPromises();
    expect(isShown()).toBe(true);

    await setOpen(false);
    expect(isShown()).toBe(false);
    expect(sheet().textContent).toBe('Lijst');
    await slideAway();
    expect(sheet().textContent).toBe('');
  });

  it('holds the page still for as long as it is in view', async () => {
    await mountSheet();
    expect(document.body.style.overflow).toBe('');
    await setOpen(true);
    expect(document.body.style.overflow).toBe('hidden');
    await setOpen(false);
    expect(document.body.style.overflow).toBe('hidden');
    await slideAway();
    expect(document.body.style.overflow).toBe('');
  });

  it('is closed by the reader too', async () => {
    await mountSheet();
    await setOpen(true);
    await slideAway();
    expect(isOpen.value).toBe(false);
    expect(document.body.style.overflow).toBe('');
  });

  it('closes on the way back, and keeps the page', async () => {
    await mountSheet();
    await router.push('/twee');
    await setOpen(true);
    router.back();
    await flushPromises();
    expect(isOpen.value).toBe(false);
    expect(router.currentRoute.value.path).toBe('/twee');

    await router.push('/een');
    expect(router.currentRoute.value.path).toBe('/een');
  });

  // The guard of the app asks the server who this is first.
  it('closes on the way back without waiting for the other guards', async () => {
    await mountSheet();
    await router.push('/twee');
    await setOpen(true);
    let answer!: () => void;
    slowGuard = () => new Promise<void>((resolve) => (answer = resolve));
    router.back();
    expect(isOpen.value).toBe(false);
    await flushPromises();
    answer();
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/twee');
  });

  it('closes for a page that is opened from outside it, such as from a notification', async () => {
    await mountSheet();
    await setOpen(true);
    await router.push('/twee');
    expect(isOpen.value).toBe(false);
    expect(router.currentRoute.value.path).toBe('/twee');
  });

  it('closes too when it was opened while the other page was loading', async () => {
    await mountSheet();
    let load!: () => void;
    slowGuard = () => new Promise<void>((resolve) => (load = resolve));
    const going = router.push('/twee');
    await flushPromises();
    await setOpen(true);
    load();
    await going;
    expect(isOpen.value).toBe(false);
  });

  it('keeps the shortcuts of the page from working behind it', async () => {
    await mountSheet();
    expect(isOverlayOpen()).toBe(false);
    await setOpen(true);
    expect(isOverlayOpen()).toBe(true);
    await setOpen(false);
    await slideAway();
    expect(isOverlayOpen()).toBe(false);
  });

  it('leaves focus on the button that opened it, and hands it to the title without one', async () => {
    await mountSheet();
    const button = document.querySelector('button')!;
    button.focus();
    await setOpen(true);
    await slideAway();
    expect(document.activeElement).toBe(button);

    await setOpen(true);
    button.remove();
    sheet().focus();
    await slideAway();
    expect(document.activeElement?.id).toBe('page-title');
  });

  it('hands focus to the title of the page that was picked in it', async () => {
    await mountSheet();
    document.querySelector('button')!.focus();
    await setOpen(true);
    isOpen.value = false;
    await router.push('/twee');
    await slideAway();
    expect(document.activeElement?.id).toBe('page-title');
  });

  it('lets go of the page and of the router when it goes while open', async () => {
    await router.push('/een');
    const closed = vi.fn();
    const isThere = ref(true);
    const Host = defineComponent({
      components: { PanelSheet },
      setup: () => ({ isOpen, isThere, closed }),
      template: `<h1 id="page-title">Pagina</h1>
        <PanelSheet v-if="isThere" v-model:open="isOpen" label="Kanalen" @closed="closed"><p>Lijst</p></PanelSheet>`,
    });
    mount(Host, { attachTo: document.body, global: { plugins: [router] } });
    await setOpen(true);
    expect(document.body.style.overflow).toBe('hidden');
    isThere.value = false;
    await flushPromises();
    expect(document.body.style.overflow).toBe('');
    expect(isOpen.value).toBe(false);
    expect(closed).toHaveBeenCalledOnce();
    expect(document.activeElement?.id).toBe('page-title');
    await router.push('/twee');
    expect(router.currentRoute.value.path).toBe('/twee');
  });
});
