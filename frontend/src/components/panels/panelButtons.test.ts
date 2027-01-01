import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';

import { hidePanel, isPanelHidden, type PanelId } from '../../stores/hiddenPanels';
import { isSheetOpen, sheetPanel } from '../../stores/panelSheet';
import HidePanelButton from './HidePanelButton.vue';
import ShowPanelButtons from './ShowPanelButtons.vue';

/** Two panels with a button each, and a page that brings back those that are hidden. */
function mountPanels(sheets: PanelId[] = []) {
  return mount({
    components: { HidePanelButton, ShowPanelButtons },
    setup: () => ({
      isPanelHidden,
      hidden: () => (['menu', 'teams'] as PanelId[]).filter(isPanelHidden),
      sheets,
    }),
    template: `<div>
      <nav><HidePanelButton v-if="!isPanelHidden('menu')" panel="menu" /></nav>
      <aside><HidePanelButton v-if="!isPanelHidden('teams')" panel="teams" /></aside>
      <main><ShowPanelButtons :panels="hidden()" :sheets="sheets" /></main>
    </div>`,
  }, { attachTo: document.body });
}

const frames = async (count: number) => {
  for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame);
};

/** As NLDD does it: the event comes from the item, and the menu has the listener. */
async function choose(w: ReturnType<typeof mountPanels>, text: string) {
  w.get(`main nldd-menu-item[text="${text}"]`).element.dispatchEvent(new CustomEvent('select', { bubbles: true }));
  await flushPromises();
}

enableAutoUnmount(afterEach);

describe('the buttons of a panel', () => {
  beforeEach(() => {
    isSheetOpen.value = false;
    hidePanel('menu', false);
    hidePanel('teams', false);
  });

  it('hide it, and bring it back', async () => {
    const w = mountPanels();
    expect(w.get('nav nldd-icon-button').attributes('text')).toBe('Menu verbergen');
    expect(w.get('main').element.children).toHaveLength(0);

    await w.get('nav nldd-icon-button').trigger('click');
    expect(isPanelHidden('menu')).toBe(true);
    expect(isPanelHidden('teams')).toBe(false);

    const show = w.get('main nldd-icon-button');
    expect(show.attributes('text')).toBe('Menu tonen');
    expect(show.attributes('expandable')).toBeUndefined();
    await show.trigger('click');
    expect(isPanelHidden('menu')).toBe(false);
  });

  it('are one button with a menu for more than one, in the order they stand in', async () => {
    hidePanel('teams', true);
    hidePanel('menu', true);
    const w = mountPanels();
    const buttons = w.findAll('main nldd-icon-button');
    expect(buttons.map((button) => button.attributes('text'))).toEqual(['Panelen tonen']);
    expect(w.findAll('main nldd-menu-item').map((item) => item.attributes('text')))
      .toEqual(['Menu', 'Teams', 'Alles tonen']);

    await choose(w, 'Teams');
    expect(isPanelHidden('teams')).toBe(false);
    expect(isPanelHidden('menu')).toBe(true);
    expect(document.activeElement).toBe(w.get('aside [data-panel-button="teams"]').element);

    await w.get('aside nldd-icon-button').trigger('click');
    await nextTick();
    // Hidden with the menu, so it is one of two there.
    expect(document.activeElement).toBe(w.get('main [data-panel-button="menu teams"]').element);
    await choose(w, 'Alles tonen');
    expect(isPanelHidden('menu')).toBe(false);
    expect(isPanelHidden('teams')).toBe(false);
  });

  it('open a panel without room over the page', async () => {
    const w = mountPanels(['channels']);
    await w.get('main [data-panel-button="channels"]').trigger('click');
    expect(isSheetOpen.value).toBe(true);
    expect(sheetPanel.value).toBe('channels');

    isSheetOpen.value = false;
    hidePanel('menu', true);
    await nextTick();
    // There is one to bring back, so there is no "all".
    expect(w.findAll('main nldd-menu-item').map((item) => item.attributes('text'))).toEqual(['Menu', 'Kanalen']);
    await choose(w, 'Kanalen');
    expect(isSheetOpen.value).toBe(true);
    expect(isPanelHidden('menu')).toBe(true);
  });

  it('hand focus to the one that takes over', async () => {
    const w = mountPanels();
    await w.get('aside nldd-icon-button').trigger('click');
    await nextTick();
    expect(document.activeElement).toBe(w.get('main [data-panel-button="teams"]').element);
    await w.get('main [data-panel-button="teams"]').trigger('click');
    await nextTick();
    expect(document.activeElement).toBe(w.get('aside [data-panel-button="teams"]').element);
  });

  it('keep focus when the change of layout then moves them', async () => {
    const w = mountPanels();
    await w.get('aside nldd-icon-button').trigger('click');
    await nextTick();
    // The way the other panel's return goes: the button is drawn anew.
    hidePanel('teams', false);
    await nextTick();
    expect(document.activeElement).toBe(document.body);
    await frames(2);
    expect(document.activeElement).toBe(w.get('aside [data-panel-button="teams"]').element);
  });

  it('leave focus alone once the reader moved it', async () => {
    const w = mountPanels();
    await w.get('aside nldd-icon-button').trigger('click');
    await nextTick();
    const elsewhere = w.get('nav nldd-icon-button').element as HTMLElement;
    elsewhere.focus();
    await frames(12);
    expect(document.activeElement).toBe(elsewhere);
  });
});
