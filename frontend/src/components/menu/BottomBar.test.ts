import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

const { push, openComposer } = vi.hoisted(() => ({ push: vi.fn(), openComposer: vi.fn() }));
const route = reactive({ name: 'postvak' });
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push, resolve: ({ name }: { name: string }) => ({ href: `/${name}` }) }),
}));
vi.mock('../../stores/composer', () => ({ useComposer: () => ({ open: openComposer }) }));

import { isMenuSheetOpen, openPagePanel } from '../../stores/menuPanel';
import BottomBar from './BottomBar.vue';

type Bar = ReturnType<typeof mountBar>;
const mountBar = () => mount(BottomBar);

/** On the item itself: it carries the listener. */
function tap(bar: Bar, text: string, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
  bar.get(`nldd-tab-bar-item[text="${text}"]`).element.dispatchEvent(event);
  return event;
}
const current = (bar: Bar) => bar.findAll('nldd-tab-bar-item[current]').map((item) => item.attributes('text'));

enableAutoUnmount(afterEach);

describe('BottomBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    route.name = 'postvak';
    isMenuSheetOpen.value = false;
    openPagePanel.value = undefined;
  });

  it('opens the menu and a new message', async () => {
    const bar = mountBar();
    await bar.get('nldd-icon-button[text="Menu"]').trigger('click');
    expect(isMenuSheetOpen.value).toBe(true);
    await bar.get('nldd-icon-button[text="Nieuw bericht"]').trigger('click');
    expect(openComposer).toHaveBeenCalledOnce();
  });

  it.each([
    ['postvak', ['Postvak']],
    ['nog-te-doen', ['Nog te doen']],
    ['channel', []],
  ])('marks where the reader is (%s)', (name, marked) => {
    route.name = name;
    expect(current(mountBar())).toEqual(marked);
  });

  it('opens a page without leaving the app, also with a panel on the one that is left', () => {
    const openPanel = vi.fn();
    openPagePanel.value = openPanel;
    const bar = mountBar();
    expect(bar.get('nldd-tab-bar-item[text="Nog te doen"]').attributes('href')).toBe('/nog-te-doen');
    expect(tap(bar, 'Nog te doen').defaultPrevented).toBe(true);
    expect(push).toHaveBeenCalledExactlyOnceWith({ name: 'nog-te-doen' });
    expect(openPanel).not.toHaveBeenCalled();
  });

  it('opens the panel of the page the reader is on', () => {
    route.name = 'nog-te-doen';
    const openPanel = vi.fn();
    openPagePanel.value = openPanel;
    expect(tap(mountBar(), 'Nog te doen').defaultPrevented).toBe(true);
    expect(openPanel).toHaveBeenCalledOnce();
    expect(push).not.toHaveBeenCalled();
  });

  it('goes to the start of a page without a panel', () => {
    tap(mountBar(), 'Postvak');
    expect(push).toHaveBeenCalledExactlyOnceWith({ name: 'postvak' });
  });

  it('leaves a click that asks for a new tab to the link', () => {
    expect(tap(mountBar(), 'Nog te doen', { metaKey: true }).defaultPrevented).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });

  // NLDD draws these where the bar has no room for the buttons.
  it('has all of it in the menu with the rest too', async () => {
    const bar = mountBar();
    const item = (text: string) => bar.get(`[slot="overflow"][text="${text}"], [slot="overflow"] [text="${text}"]`);
    expect(item('Postvak').attributes('selected')).toBeDefined();
    await item('Nog te doen').trigger('select');
    expect(push).toHaveBeenCalledExactlyOnceWith({ name: 'nog-te-doen' });
    await item('Menu').trigger('select');
    expect(isMenuSheetOpen.value).toBe(true);
    await item('Nieuw bericht').trigger('select');
    expect(openComposer).toHaveBeenCalledOnce();
  });
});
