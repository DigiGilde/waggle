import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, ref, type Ref } from 'vue';
import type { Router } from 'vue-router';

import type { AllTargetsState, SidebarState } from '../../api/mmCompose';

const { useAllTargets, useSidebars } = vi.hoisted(() => ({ useAllTargets: vi.fn(), useSidebars: vi.fn() }));
vi.mock('../../api/mmCompose', () => ({ useAllTargets, useSidebars }));
vi.mock('../../api/unread', async (original) => ({
  ...(await original<object>()),
  useUnread: () => ref({ rows: [] }),
}));

import { isSheetOpen, openSheet, sheetPanel } from '../../stores/panelSheet';
import { click, step, stepBack, TestSheet } from '../panels/testSheet';
import ChannelPanels from './ChannelPanels.vue';
import { arranged, category, channelRouter, NOOR, OPS, target, targetsState } from './testTargets';

const ITEMS = [target('algemeen'), target('random'), target('ops', OPS), NOOR];
const TEAMS = ['Beheer en Operatie', 'Digitale Overheid', 'Directe berichten'];
const CHANNEL = '/kanalen/a1/random';

let router: Router;
let targets: Ref<AllTargetsState>;
let arrangements: Ref<Record<string, SidebarState>>;

async function open(panel: 'teams' | 'channels', path = CHANNEL, state: Partial<AllTargetsState> = {}) {
  targets.value = targetsState({ items: ITEMS, ...state });
  await router.push(path);
  mount(
    { components: { TestSheet, ChannelPanels }, template: '<TestSheet><ChannelPanels /></TestSheet>' },
    { attachTo: document.body, global: { plugins: [router] } },
  );
  await show(panel);
}
async function show(panel: 'teams' | 'channels') {
  openSheet(panel);
  await flushPromises();
}

const names = () => Array.from(step().querySelectorAll('nldd-text-cell'), (cell) => cell.getAttribute('text'));
const pick = (text: string) => click(step().querySelector(`nldd-list-item:has(nldd-text-cell[text="${text}"])`)!);
async function search(value: string) {
  step().querySelector('nldd-search-field')!.dispatchEvent(new CustomEvent('input', { detail: { value } }));
  await flushPromises();
}
/** What NLDD says once it has slid away. */
async function slideAway() {
  document.querySelector('nldd-sheet')!.dispatchEvent(new CustomEvent('close'));
  await flushPromises();
}

enableAutoUnmount(afterEach);

describe('ChannelPanels', () => {
  beforeEach(() => {
    isSheetOpen.value = false;
    targets = ref(targetsState()) as Ref<AllTargetsState>;
    useAllTargets.mockReturnValue(targets);
    arrangements = ref({});
    useSidebars.mockImplementation(() => computed(() => ({ byAccount: arrangements.value, retryFailed: vi.fn() })));
    router = channelRouter();
  });

  it('goes from one channel to another', async () => {
    await open('channels');
    expect(names()).toEqual(['algemeen', 'random']);
    await pick('algemeen');
    expect(router.currentRoute.value.path).toBe('/kanalen/a1/algemeen');
    expect(isSheetOpen.value).toBe(false);
  });

  it('closes for the channel that is open, which stays as it was', async () => {
    await open('channels');
    const push = vi.spyOn(router, 'push');
    await pick('random');
    expect(isSheetOpen.value).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });

  it('goes by way of the teams to one in another team, and starts anew the next time', async () => {
    await open('channels');
    await stepBack();
    expect(names()).toEqual(TEAMS);
    expect(document.activeElement).toBe(step().querySelector('[current]'));

    await pick('Beheer en Operatie');
    expect(names()).toEqual(['ops']);
    expect(document.activeElement).toBe(step());
    expect(router.currentRoute.value.path).toBe(CHANNEL);
    await stepBack();
    expect(step().querySelector('[current]')!.getAttribute('data-group')).toBe('a1:t2');
    expect(document.activeElement).toBe(step().querySelector('[current]'));

    await slideAway();
    await show('channels');
    expect(names()).toEqual(['algemeen', 'random']);
  });

  it('waits for the arrangement of a server, and follows it', async () => {
    arrangements.value = { a1: 'loading' };
    await open('teams');
    expect(names()).toEqual([]);
    expect(step().querySelector('nldd-activity-indicator')!.getAttribute('text')).toBe('Kanalen laden...');

    arrangements.value = arranged([category('favorites', ['random']), category('channels', ['algemeen'])], ['t1', 't2']);
    await flushPromises();
    expect(names()).toEqual(['Digitale Overheid', 'Beheer en Operatie', 'Directe berichten']);
    await pick('Digitale Overheid');
    expect(names()).toEqual(['random', 'algemeen']);
    expect(Array.from(step().querySelectorAll('nldd-title-cell'), (cell) => cell.getAttribute('text')))
      .toEqual(['Favorieten', 'Kanalen']);
  });

  it('leads on from the menu of any page, and back to it', async () => {
    await open('teams', '/');
    expect(names()).toEqual(TEAMS);
    await pick('Digitale Overheid');
    expect(names()).toEqual(['algemeen', 'random']);
    await pick('random');
    expect(router.currentRoute.value.path).toBe(CHANNEL);

    await slideAway();
    await show('teams');
    await stepBack();
    expect(sheetPanel.value).toBe('menu');
    expect(isSheetOpen.value).toBe(true);
  });

  it('starts the list of another team at its top, as far as it was at first', async () => {
    const many = Array.from({ length: 250 }, (_, i) => target(`kanaal-${i}`));
    const more = Array.from({ length: 150 }, (_, i) => target(`ops-${i}`, OPS));
    await open('channels', '/kanalen/a1/kanaal-0', { items: [...many, ...more] });
    const first = step();
    await click(step().querySelector('nldd-button[text="Toon meer"]')!);
    expect(names()).toHaveLength(200);
    await stepBack();
    await pick('Beheer en Operatie');
    expect(step()).not.toBe(first);
    expect(names()).toHaveLength(100);
  });

  it('knows the open channel after the lists came in anew', async () => {
    await open('channels');
    await stepBack();
    await pick('Digitale Overheid');
    targets.value = targetsState({ items: ITEMS.map((t) => ({ ...t })) });
    await flushPromises();
    const push = vi.spyOn(router, 'push');
    await pick('random');
    expect(push).not.toHaveBeenCalled();
  });

  it('focuses the panel with the teams where a search stands in for their list', async () => {
    await open('teams');
    await search('ops');
    await show('channels');
    await stepBack();
    expect(names()).toEqual(['ops']);
    expect(document.activeElement).toBe(step());
  });

  it('says what is the matter with the team of the open channel', async () => {
    await open('channels', CHANNEL, { items: [], isLoading: true });
    expect(step().querySelector('nldd-activity-indicator')!.getAttribute('text')).toBe('Kanalen laden...');
    targets.value = targetsState({ items: ITEMS });
    await flushPromises();
    expect(names()).toEqual(['algemeen', 'random']);
  });
});
