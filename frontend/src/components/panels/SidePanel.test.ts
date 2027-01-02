import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { stepUp } = vi.hoisted(() => ({ stepUp: vi.fn() }));
vi.mock('../../composables/useStepUp', () => ({ useStepUp: () => stepUp }));
vi.mock('../PageShell.vue', () => ({
  default: { name: 'PageShell', props: ['title', 'parent', 'sheetPanel'], template: '<main><slot /></main>' },
}));

import { useComposer } from '../../stores/composer';
import type { PanelId } from '../../stores/hiddenPanels';
import { isSheetOpen, onSheetClosed, openSheet } from '../../stores/panelSheet';
import SidePanel from './SidePanel.vue';

const PARENT = { text: 'Teams', to: { name: 'channels' } };

function mountPanel(props: Partial<InstanceType<typeof SidePanel>['$props']> = {}) {
  return mount(SidePanel, {
    props: {
      panel: 'channels',
      title: 'Digitale Overheid',
      place: 'secondary-sidebar',
      isPage: false,
      isOpened: false,
      canHide: true,
      hiddenPanels: [],
      ...props,
    },
    slots: { default: '<p>Lijst</p>' },
  });
}

enableAutoUnmount(afterEach);

describe('SidePanel', () => {
  beforeEach(() => stepUp.mockReset());

  it('is a named pane beside the page', () => {
    const pane = mountPanel({ supportingText: 'Rijksoverheid' }).get('nldd-page');
    expect(pane.attributes()).toMatchObject({ 'slot': 'secondary-sidebar', 'accessible-label': 'Digitale Overheid' });
    expect(pane.get('nldd-top-title-bar').attributes())
      .toMatchObject({ 'text': 'Digitale Overheid', 'supporting-text': 'Rijksoverheid' });
    expect(pane.text()).toContain('Lijst');
  });

  it('has the heading of the page only when it is what the address stands for', () => {
    const beside = mountPanel();
    expect(beside.get('nldd-top-title-bar').attributes('heading-level')).toBe('2');
    expect(beside.find('#page-title').exists()).toBe(false);

    const opened = mountPanel({ isOpened: true });
    expect(opened.get('nldd-top-title-bar').attributes('heading-level')).toBe('1');
    expect(opened.get('#page-title').attributes()).toMatchObject({ 'role': 'group', 'aria-label': 'Digitale Overheid' });
    expect(opened.get('#page-title').text()).toBe('Lijst');
  });

  it('has a button to hide it, where it can be hidden', () => {
    const hide = '[data-panel-button="channels"]';
    expect(mountPanel().get(hide).attributes('text')).toBe('Kanalen verbergen');
    expect(mountPanel({ canHide: false }).find(hide).exists()).toBe(false);
  });

  it('brings back the panels before it', () => {
    const names = (hiddenPanels: PanelId[]) =>
      mountPanel({ hiddenPanels }).findAll('nldd-icon-button').map((b) => b.attributes('text'));
    expect(names([])).toEqual(['Kanalen verbergen']);
    expect(names(['teams'])).toEqual(['Teams tonen', 'Kanalen verbergen']);
    expect(names(['menu', 'teams'])).toEqual(['Teams tonen', 'Menu tonen', 'Kanalen verbergen']);
  });

  it('leads back to a panel there is no room for', () => {
    expect(mountPanel().get('nldd-top-title-bar').attributes('back-text')).toBeUndefined();
    const bar = mountPanel({ parent: PARENT }).get('nldd-top-title-bar');
    // NLDD leaves the button out in a pane unless it is told to.
    expect(bar.attributes()).toMatchObject({ 'back-text': 'Teams', 'back-in-pane': 'true' });
    bar.element.dispatchEvent(new CustomEvent('back'));
    expect(stepUp).toHaveBeenCalledExactlyOnceWith(PARENT.to);
  });

  // Dispatched on the bar itself: it carries the listener.
  it('has a bar with a way back over the page, to a parent without an address', () => {
    const panel = mountPanel({ place: 'sheet', supportingText: 'Rijksoverheid', parent: { text: 'Teams' } });
    expect(panel.get('nldd-page').attributes('slot')).toBeUndefined();
    const bar = panel.get('nldd-top-title-bar');
    expect(bar.attributes()).toMatchObject({
      'text': 'Digitale Overheid', 'supporting-text': 'Rijksoverheid', 'back-text': 'Teams', 'dismiss-text': 'Sluit',
    });
    expect(panel.find('[data-panel-button]').exists()).toBe(false);
    bar.element.dispatchEvent(new CustomEvent('back'));
    expect(panel.emitted('back')).toHaveLength(1);
    expect(stepUp).not.toHaveBeenCalled();
  });

  it('has a new message at hand over the page, once the sheet is gone', async () => {
    const { isOpen: isComposing } = useComposer();
    openSheet('channels');
    await mountPanel({ place: 'sheet' }).get('nldd-top-title-bar > nldd-icon-button[slot="toolbar"]').trigger('click');
    expect(isSheetOpen.value).toBe(false);
    expect(isComposing.value).toBe(false);
    onSheetClosed();
    expect(isComposing.value).toBe(true);
  });

  it('is a page of its own on a narrow screen', () => {
    const page = mountPanel({ isPage: true, parent: PARENT });
    expect(page.getComponent({ name: 'PageShell' }).props())
      .toEqual({ title: 'Digitale Overheid', parent: PARENT, sheetPanel: 'teams' });
    expect(page.get('main h1').attributes('id')).toBe('page-title');
    expect(page.get('main').text()).toContain('Lijst');
    expect(page.find('nldd-page').exists()).toBe(false);
  });
});
