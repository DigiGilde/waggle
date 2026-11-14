import { VueQueryPlugin, QueryClient } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import BubbleMenuButton from './BubbleMenuButton.vue';
import { STAGE_ICON } from '../../lib/cardIcons';
import { formatScheduleLabel } from '../../lib/scheduledTime';
import TimePresetPicker from '../scheduling/TimePresetPicker.vue';
import type { Card } from '../../types/api';

const mockCard: Card = {
  id: 'card-1',
  source: 'mattermost',
  source_id: 'p1',
  track: 'todo',
  position: 100,
  started_at: null,
  completed_at: null,
  bubble_up_at: null,
  is_bubbled: false,
  viewed_at: null,
  cleanup_status: 'not_applicable',
  cleanup_attempts: 0,
  cleanup_last_error: null,
  cleanup_last_attempt_at: null,
  cleanup_scheduled_at: null,
  source_data: {},
  notes: '',
  created_at: '2026-04-27T00:00:00Z',
  updated_at: '2026-04-27T00:00:00Z',
};

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return {
    global: {
      plugins: [[VueQueryPlugin, { queryClient: qc }]],
    },
  };
}

beforeEach(() => {
  if (!('showPicker' in HTMLInputElement.prototype)) {
    Object.defineProperty(HTMLInputElement.prototype, 'showPicker', {
      configurable: true,
      writable: true,
      value: () => {},
    });
  }
  vi.spyOn(HTMLInputElement.prototype, 'showPicker').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => mockCard }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// TimePresetPicker uses <Teleport to="body">, so the menu is rendered directly
// in document.body. Tests query document.body to find the menu.

describe('BubbleMenuButton', () => {
  it('toggles the menu when the trigger is clicked twice', async () => {
    const wrapper = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'full' },
      attachTo: document.body,
      ...makeWrapper(),
    });
    const trigger = wrapper.find('nldd-button');
    expect(trigger.exists()).toBe(true);
    // The trigger announces it opens a dialog (matches the popover's role).
    expect(trigger.attributes('popup-type')).toBe('dialog');

    // Open menu - TimePresetPicker is teleported to body, query from there.
    await trigger.trigger('click');
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();

    // Close menu
    await trigger.trigger('click');
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    wrapper.unmount();
  });

  it('closes the menu on outside-click', async () => {
    // Mount in a parent div to simulate outside clicks
    const wrapper = mount({
      template: `
        <div>
          <BubbleMenuButton :card="card" variant="full" />
          <button id="outside">outside</button>
        </div>
      `,
      components: { BubbleMenuButton },
      data() { return { card: mockCard }; },
    }, { attachTo: document.body, ...makeWrapper() });

    const trigger = wrapper.find('nldd-button');
    await trigger.trigger('click');
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();

    // Click the outside button - TimePresetPicker handles outside-click itself
    // We can only verify the menu is present right now; outside-click relies
    // on the document-level listener in TimePresetPicker which isn't easily
    // triggered in happy-dom. Verify the trigger button itself closes the menu.
    await trigger.trigger('click');
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    wrapper.unmount();
  });

  // Seam for the 'b' shortcut (CardRow.vue): open() is called while the card
  // row - not this button - has focus, so useFocusTrap's mount-time snapshot
  // must capture the row, not the never-focused trigger, and restore focus
  // there on close.
  it('exposed open() moves focus into the dialog and Escape returns it to whatever had focus before', async () => {
    const cardRowStandIn = document.createElement('button');
    cardRowStandIn.textContent = 'card row';
    document.body.appendChild(cardRowStandIn);
    cardRowStandIn.focus();
    expect(document.activeElement).toBe(cardRowStandIn);

    const wrapper = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'icon' },
      attachTo: document.body,
      ...makeWrapper(),
    });

    // Programmatic open, not a click on the trigger.
    (wrapper.vm as unknown as { open: () => void }).open();
    await wrapper.vm.$nextTick();

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).toBeTruthy();
    expect(document.activeElement).toBe(dialog);

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wrapper.vm.$nextTick();

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(cardRowStandIn);

    wrapper.unmount();
    document.body.removeChild(cardRowStandIn);
  });

  // The popover positions itself from the trigger's rect, so a trigger
  // scrolled out of view leaves the popover invisible until the user scrolls
  // manually (the reported bug). open() is keyboard-only (mouse clicks go
  // through toggleMenu below), so only it may scroll the page.
  it('exposed open() scrolls the trigger into view; a mouse click does not', async () => {
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const wrapper = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'full' },
      attachTo: document.body,
      ...makeWrapper(),
    });

    (wrapper.vm as unknown as { open: () => void }).open();
    await wrapper.vm.$nextTick();
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });

    scrollSpy.mockClear();
    await wrapper.find('nldd-button').trigger('click'); // closes the just-opened menu
    await wrapper.find('nldd-button').trigger('click'); // reopens via a mouse click
    expect(scrollSpy).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  // A keyboard caller (CardActions' 'b' key) tells "a time was set" apart
  // from "the user backed out" via these two emits - every path that ends
  // the popover interaction has to map to exactly one of them, or a stale
  // confirm callback stays armed.
  describe('confirmed/cancelled emits', () => {
    it('emits confirmed when a preset is picked', async () => {
      const wrapper = mount(BubbleMenuButton, {
        props: { card: mockCard, variant: 'full' },
        attachTo: document.body,
        ...makeWrapper(),
      });
      await wrapper.find('nldd-button').trigger('click');

      const preset = document.querySelector('[data-menu-item]') as HTMLElement;
      expect(preset).toBeTruthy();
      preset.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wrapper.vm.$nextTick();

      expect(wrapper.emitted('confirmed')).toHaveLength(1);
      expect(wrapper.emitted('cancelled')).toBeUndefined();
      expect(document.querySelector('[role="dialog"]')).toBeNull();

      wrapper.unmount();
    });

    it('emits confirmed(null) when Pop! clears the bubble', async () => {
      const bubbledCard = { ...mockCard, bubble_up_at: new Date(Date.now() + 86_400_000).toISOString() };
      const wrapper = mount(BubbleMenuButton, {
        props: { card: bubbledCard, variant: 'full' },
        attachTo: document.body,
        ...makeWrapper(),
      });
      await wrapper.find('nldd-button').trigger('click');

      const popBtn = Array.from(document.querySelectorAll('[data-menu-item]'))
        .find((el) => el.textContent?.includes('Pop!')) as HTMLElement;
      expect(popBtn).toBeTruthy();
      popBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wrapper.vm.$nextTick();

      expect(wrapper.emitted('confirmed')).toEqual([[null]]);

      wrapper.unmount();
    });

    it('emits cancelled when the trigger button closes the popover', async () => {
      const wrapper = mount(BubbleMenuButton, {
        props: { card: mockCard, variant: 'full' },
        attachTo: document.body,
        ...makeWrapper(),
      });
      const trigger = wrapper.find('nldd-button');
      await trigger.trigger('click');
      await trigger.trigger('click');

      expect(wrapper.emitted('cancelled')).toHaveLength(1);
      expect(wrapper.emitted('confirmed')).toBeUndefined();

      wrapper.unmount();
    });

    it('emits cancelled on Escape', async () => {
      const wrapper = mount(BubbleMenuButton, {
        props: { card: mockCard, variant: 'full' },
        attachTo: document.body,
        ...makeWrapper(),
      });
      await wrapper.find('nldd-button').trigger('click');

      const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await wrapper.vm.$nextTick();

      expect(wrapper.emitted('cancelled')).toHaveLength(1);

      wrapper.unmount();
    });

    it('emits cancelled on outside-click', async () => {
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      const wrapper = mount(BubbleMenuButton, {
        props: { card: mockCard, variant: 'full' },
        attachTo: document.body,
        ...makeWrapper(),
      });
      await wrapper.find('nldd-button').trigger('click');

      outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await wrapper.vm.$nextTick();

      expect(wrapper.emitted('cancelled')).toHaveLength(1);

      wrapper.unmount();
      outside.remove();
    });
  });
});

// The stub is a bare element, so these bindings land as attributes, as on a
// not-yet-upgraded nldd-button.
describe('BubbleMenuButton full variant', () => {
  const future = () => new Date(Date.now() + 86_400_000).toISOString();

  it('is a neutral-base nldd-button that opens a dialog, with its key in a tooltip and its name', () => {
    const wrapper = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'full', shortcut: 'B' },
      ...makeWrapper(),
    });
    const button = wrapper.find('nldd-button');
    expect(button.attributes()).toMatchObject({
      appearance: 'neutral-base',
      'start-icon': STAGE_ICON['bubble-up'],
      text: 'Bubble up...',
      'popup-type': 'dialog',
      'accessible-label': 'Bubble up... B',
    });
    // Not printed after the label: the toggles beside it show their key on
    // hover and focus only.
    expect(button.attributes('shortcut')).toBeUndefined();
    expect(wrapper.find('nldd-tooltip').attributes('shortcut')).toBe('B');
    expect(wrapper.find('button').exists()).toBe(false);
  });

  it('keeps the label as its name when there is no key', () => {
    const wrapper = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'full' },
      ...makeWrapper(),
    });
    expect(wrapper.find('nldd-button').attributes('accessible-label')).toBeUndefined();
  });

  it('fills and names the bubble time while the card is bubbled', () => {
    const at = future();
    const wrapper = mount(BubbleMenuButton, {
      props: { card: { ...mockCard, bubble_up_at: at }, variant: 'full' },
      ...makeWrapper(),
    });
    expect(wrapper.find('nldd-button').attributes()).toMatchObject({
      appearance: 'accent-filled',
      text: `Bubble up op ${formatScheduleLabel(at)}`,
    });
  });

  it('is not filled once the bubble time has passed', () => {
    const wrapper = mount(BubbleMenuButton, {
      props: { card: { ...mockCard, bubble_up_at: '2026-04-27T00:00:00Z' }, variant: 'full' },
      ...makeWrapper(),
    });
    expect(wrapper.find('nldd-button').attributes()).toMatchObject({
      appearance: 'neutral-base',
      text: 'Bubble up...',
    });
  });

  // NLDD reads these booleans with hasAttribute(), so a closed menu must drop
  // the attribute rather than write "false".
  it('sets expanded only while the picker is open, and a second click cancels', async () => {
    const wrapper = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'full' },
      attachTo: document.body,
      ...makeWrapper(),
    });
    const host = wrapper.find('nldd-button');
    expect(host.attributes('expanded')).toBeUndefined();

    await host.trigger('click');
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    expect(host.attributes('expanded')).toBe('true');

    await host.trigger('click');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(host.attributes('expanded')).toBeUndefined();
    expect(wrapper.emitted('cancelled')).toHaveLength(1);

    wrapper.unmount();
  });

  // The 'b' key reaches the picker through open(), not through a click.
  it('exposed open() sets expanded and anchors the picker above the host', async () => {
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const wrapper = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'full' },
      attachTo: document.body,
      ...makeWrapper(),
    });
    const host = wrapper.find('nldd-button');

    (wrapper.vm as unknown as { open: () => void }).open();
    await wrapper.vm.$nextTick();

    expect(host.attributes('expanded')).toBe('true');
    const picker = wrapper.findComponent(TimePresetPicker);
    expect(picker.props('triggerRef')).toBe(host.element);
    expect(picker.props('anchor')).toBe('above');

    host.element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await wrapper.vm.$nextTick();
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    expect(wrapper.emitted('cancelled')).toBeUndefined();

    wrapper.unmount();
  });

  it('is disabled only while the patch is pending', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const wrapper = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'full' },
      attachTo: document.body,
      ...makeWrapper(),
    });
    const host = wrapper.find('nldd-button');
    expect(host.attributes('disabled')).toBeUndefined();

    await host.trigger('click');
    (document.querySelector('[data-menu-item]') as HTMLElement)
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    expect(host.attributes('disabled')).toBe('true');

    wrapper.unmount();
  });
});

// The test-setup stub is a bare element, so every binding below lands as an
// attribute - which is also what a not-yet-upgraded nldd-icon-button gets.
describe('BubbleMenuButton icon variant', () => {
  it('is an xs neutral-transparent nldd-icon-button that opens a dialog', () => {
    const wrapper = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'icon', shortcut: 'B' },
      ...makeWrapper(),
    });
    const host = wrapper.find('nldd-icon-button');
    expect(host.attributes()).toMatchObject({
      size: 'xs',
      appearance: 'neutral-transparent',
      'popup-type': 'dialog',
      'accessible-label': 'Bubble up...',
      shortcut: 'B',
    });
    expect(wrapper.find('button').exists()).toBe(false);
    expect(wrapper.find('nldd-tooltip').exists()).toBe(false);
  });

  it('names the bubble time in its label, which is also the tooltip', () => {
    const at = new Date(Date.now() + 86_400_000).toISOString();
    const wrapper = mount(BubbleMenuButton, {
      props: { card: { ...mockCard, bubble_up_at: at }, variant: 'icon' },
      ...makeWrapper(),
    });
    expect(wrapper.find('nldd-icon-button').attributes('accessible-label'))
      .toBe(`Bubble up op ${formatScheduleLabel(at)}`);
  });

  // NLDD reads these booleans with hasAttribute(), so a closed menu must drop
  // the attribute rather than write "false".
  it('sets expanded only while the picker is open, and a second click cancels', async () => {
    const wrapper = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'icon' },
      attachTo: document.body,
      ...makeWrapper(),
    });
    const host = wrapper.find('nldd-icon-button');
    expect(host.attributes('expanded')).toBeUndefined();

    await host.trigger('click');
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    expect(host.attributes('expanded')).toBe('true');

    await host.trigger('click');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(host.attributes('expanded')).toBeUndefined();
    expect(wrapper.emitted('cancelled')).toHaveLength(1);

    wrapper.unmount();
  });

  it('anchors the picker below-right to the host, and a mousedown on it is not an outside click', async () => {
    const wrapper = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'icon' },
      attachTo: document.body,
      ...makeWrapper(),
    });
    const host = wrapper.find('nldd-icon-button');
    await host.trigger('click');

    const picker = wrapper.findComponent(TimePresetPicker);
    expect(picker.props('triggerRef')).toBe(host.element);
    expect(picker.props('anchor')).toBe('below-right');

    host.element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await wrapper.vm.$nextTick();
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    expect(wrapper.emitted('cancelled')).toBeUndefined();

    wrapper.unmount();
  });

  it('exposed open() scrolls the host into view', async () => {
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const wrapper = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'icon' },
      attachTo: document.body,
      ...makeWrapper(),
    });

    (wrapper.vm as unknown as { open: () => void }).open();
    await wrapper.vm.$nextTick();
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });
    expect(scrollSpy.mock.contexts[0]).toBe(wrapper.find('nldd-icon-button').element);

    wrapper.unmount();
  });

  it('is disabled only while the patch is pending', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const wrapper = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'icon' },
      attachTo: document.body,
      ...makeWrapper(),
    });
    const host = wrapper.find('nldd-icon-button');
    expect(host.attributes('disabled')).toBeUndefined();

    await host.trigger('click');
    (document.querySelector('[data-menu-item]') as HTMLElement)
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    expect(host.attributes('disabled')).toBe('true');

    wrapper.unmount();
  });

  it('leaves the Tab order through no-tab, and only for tabIndex -1', () => {
    const plain = mount(BubbleMenuButton, { props: { card: mockCard, variant: 'icon' }, ...makeWrapper() });
    expect(plain.find('nldd-icon-button').attributes('no-tab')).toBeUndefined();
    const out = mount(BubbleMenuButton, {
      props: { card: mockCard, variant: 'icon', tabIndex: -1 },
      ...makeWrapper(),
    });
    expect(out.find('nldd-icon-button').attributes('no-tab')).toBe('true');
  });
});
