import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';

import TimePresetPicker from './TimePresetPicker.vue';
import type { TimePreset } from '../../lib/scheduledTime';
import { isNestedOverlayOpen, isOverlayOpen } from '../../stores/overlayHost';

const presets: TimePreset[] = [
  { key: 'a', label: 'Preset A', iso: '2026-05-01T09:00:00.000Z' },
  { key: 'b', label: 'Preset B', iso: '2026-05-02T09:00:00.000Z' },
];

beforeEach(() => {
  // jsdom mist showPicker - definieer + stub zodat code-pad niet crasht.
  if (!('showPicker' in HTMLInputElement.prototype)) {
    Object.defineProperty(HTMLInputElement.prototype, 'showPicker', {
      configurable: true,
      writable: true,
      value: () => {},
    });
  }
  vi.spyOn(HTMLInputElement.prototype, 'showPicker').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// TimePresetPicker uses <Teleport to="body">, so content is rendered in
// document.body, not inside the wrapper element. Tests query document.body
// directly and unmount after each case to avoid leaking DOM nodes.

/**
 * An nldd-button or a row of the preset list. Its label is a `text` attribute
 * on a custom element that does not boot here - not text content. Clicking the
 * host still reaches Vue's @click listener.
 */
function actionButton(label: string | RegExp): HTMLElement | undefined {
  return Array.from(
    document.querySelectorAll('[role="dialog"] nldd-button, [role="dialog"] [data-menu-item]'),
  ).find((el) => {
    const text = (el.querySelector('nldd-text-cell') ?? el).getAttribute('text') ?? '';
    return typeof label === 'string' ? text === label : label.test(text);
  }) as HTMLElement | undefined;
}

describe('TimePresetPicker', () => {
  it('renders presets and calls onSelect on click', async () => {
    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      attachTo: document.body,
    });

    // Find via document since menu is teleported to body.
    const presetA = actionButton('Preset A');
    expect(presetA).toBeTruthy();
    presetA!.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('select')).toBeTruthy();
    expect(wrapper.emitted('select')![0]).toEqual(['2026-05-01T09:00:00.000Z']);

    wrapper.unmount();
  });

  it('keeps focus inside the dialog when stepping back from the custom view', async () => {
    const wrapper = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });
    const root = document.querySelector('[role="dialog"]') as HTMLElement;
    actionButton('Zelf kiezen…')!.click();
    await flushPromises();
    // Step back via "Terug"; the button that had focus is now unmounted.
    actionButton('Terug')!.click();
    await flushPromises();

    // Focus is pulled back onto the dialog, not lost to <body> (which would
    // put Tab and Escape out of reach). Without the fix, activeElement is <body>.
    expect(document.activeElement).toBe(root);
    wrapper.unmount();
  });

  it('Escape on the custom view steps back and still cancels the event', async () => {
    const wrapper = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });
    actionButton('Zelf kiezen…')!.click();
    await flushPromises();
    expect(document.querySelector('[role="dialog"] nldd-date-field')).toBeTruthy();

    const root = document.querySelector('[role="dialog"]')!;
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    root.dispatchEvent(ev);
    await flushPromises();

    // This branch closes nothing, so an uncancelled event would take the card
    // modal down while the picker merely returned to its first screen.
    expect(wrapper.emitted('close')).toBeFalsy();
    expect(document.querySelector('[role="dialog"] nldd-date-field')).toBeNull();
    expect(ev.defaultPrevented).toBe(true);

    wrapper.unmount();
  });

  it('renders the date field when "Zelf kiezen..." is clicked', async () => {
    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      attachTo: document.body,
    });

    const selfChoose = actionButton('Zelf kiezen…');
    expect(selfChoose).toBeTruthy();
    selfChoose!.click();
    await wrapper.vm.$nextTick();
    const dateField = document.querySelector('[role="dialog"] nldd-date-field');
    expect(dateField).toBeTruthy();

    wrapper.unmount();
  });

  it('asks for the date first, then the time, which defaults to 08:00', async () => {
    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      attachTo: document.body,
    });

    const selfChoose = actionButton('Zelf kiezen…');
    selfChoose!.click();
    await wrapper.vm.$nextTick();

    const timeField = document.querySelector('[role="dialog"] nldd-time-field') as HTMLElement | null;
    const dateField = document.querySelector('[role="dialog"] nldd-date-field') as HTMLElement | null;
    expect(timeField).toBeTruthy();
    expect(dateField).toBeTruthy();
    // Vue binds :value as an attribute on the (non-booting) custom element.
    expect(timeField!.getAttribute('value')).toBe('08:00');
    expect(dateField!.getAttribute('value')).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    expect(dateField!.compareDocumentPosition(timeField!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    wrapper.unmount();
  });

  it('schedules via the plan button, never on Enter in the fields', async () => {
    // customDefault seeds 12:30 so the test needs no typing: nldd-time-field is
    // a stub here, so its own parsing never runs.
    const customDefault = new Date(2026, 0, 15, 12, 30);
    const wrapper = mount(TimePresetPicker, {
      props: { presets, customDefault, submitLabel: 'Plannen' },
      attachTo: document.body,
    });

    actionButton('Zelf kiezen…')!.click();
    await wrapper.vm.$nextTick();

    const dateField = document.querySelector('[role="dialog"] nldd-date-field') as HTMLElement;
    // nldd-date-field emits a CustomEvent('change') carrying the ISO date in detail.
    dateField.dispatchEvent(new CustomEvent('change', { detail: { value: '2099-12-31' }, bubbles: true }));
    await wrapper.vm.$nextTick();

    // Enter in either field must NOT schedule - submission is via the button only.
    const timeField = document.querySelector('[role="dialog"] nldd-time-field') as HTMLElement;
    timeField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    dateField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('select')).toBeFalsy();

    // The explicit "Plannen" button schedules (its label may carry a far-future
    // suffix like "Plannen (over N dagen)", so match on the prefix).
    actionButton(/^Plannen/)!.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('select')).toBeTruthy();
    // ISO van local 2026-12-31 12:30 - matcht op datum-deel.
    expect(wrapper.emitted('select')![0][0] as string).toMatch(/^2099-12-31T/);

    wrapper.unmount();
  });

  /**
   * Fire the change a real nldd-date-field/-time-field sends: the stub has no
   * ElementInternals, so give it the one NLDD exposes, with its verdict.
   */
  function commitField(field: HTMLElement, value: string, validationMessage: string) {
    Object.defineProperty(field, 'internals', {
      configurable: true,
      value: { validationMessage },
    });
    field.dispatchEvent(new CustomEvent('change', { detail: { value }, bubbles: true }));
  }

  async function openCustom() {
    actionButton('Zelf kiezen…')!.click();
    await flushPromises();
  }

  it('marks a rejected date invalid with its message and blocks planning', async () => {
    const wrapper = mount(TimePresetPicker, {
      props: { presets, submitLabel: 'Plannen' },
      attachTo: document.body,
    });
    await openCustom();

    const dateField = document.querySelector('[role="dialog"] nldd-date-field') as HTMLElement;
    commitField(dateField, '', 'Vul een datum in vanaf 30-10-2026');
    await flushPromises();

    expect(dateField.hasAttribute('invalid')).toBe(true);
    const item = dateField.parentElement!.querySelector('nldd-validation-item')!;
    expect(dateField.getAttribute('unmet')).toBe(item.id);
    expect(item.textContent?.trim()).toBe('Vul een datum in vanaf 30-10-2026');

    const plan = actionButton(/^Plannen/)!;
    expect(plan.getAttribute('disabled')).toBe('true');
    plan.click();
    await flushPromises();
    expect(wrapper.emitted('select')).toBeFalsy();

    // A valid date clears the error and lets the plan through.
    commitField(dateField, '2099-12-31', '');
    await flushPromises();
    expect(dateField.hasAttribute('invalid')).toBe(false);
    expect(dateField.hasAttribute('unmet')).toBe(false);
    expect(item.textContent?.trim()).toBe('');
    actionButton(/^Plannen/)!.click();
    await flushPromises();
    expect(wrapper.emitted('select')![0][0] as string).toMatch(/^2099-12-31T/);

    wrapper.unmount();
  });

  it('marks a rejected time invalid, and drops both errors on stepping back', async () => {
    const wrapper = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });
    await openCustom();

    const timeField = document.querySelector('[role="dialog"] nldd-time-field') as HTMLElement;
    commitField(timeField, '', 'Vul een tijd in als uu:mm');
    await flushPromises();
    expect(timeField.hasAttribute('invalid')).toBe(true);
    expect(timeField.parentElement!.querySelector('nldd-validation-item')!.textContent?.trim())
      .toBe('Vul een tijd in als uu:mm');
    expect(actionButton(/^Plannen/)!.getAttribute('disabled')).toBe('true');

    // The remounted field no longer holds the rejected text, so no stale error.
    actionButton('Terug')!.click();
    await flushPromises();
    await openCustom();
    const fresh = document.querySelector('[role="dialog"] nldd-time-field') as HTMLElement;
    expect(fresh.hasAttribute('invalid')).toBe(false);

    wrapper.unmount();
  });

  describe('with a fixed clock at 30-10-2026 14:31:20', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 9, 30, 14, 31, 20));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    // The stub gets `disabled="false"` for false, so hasAttribute() is always true.
    const planDisabled = () => actionButton(/^Plannen/)!.getAttribute('disabled') === 'true';
    const timeItem = (field: HTMLElement) =>
      field.parentElement!.querySelector('nldd-validation-item')!.textContent?.trim();

    it('rejects a time already past today, also when today is picked after the time', async () => {
      const wrapper = mount(TimePresetPicker, {
        props: { presets, submitLabel: 'Plannen' },
        attachTo: document.body,
      });
      await openCustom();
      const timeField = document.querySelector('[role="dialog"] nldd-time-field') as HTMLElement;
      const dateField = document.querySelector('[role="dialog"] nldd-date-field') as HTMLElement;

      // Tomorrow 09:00 is fine.
      commitField(timeField, '09:00', '');
      await flushPromises();
      expect(timeField.hasAttribute('invalid')).toBe(false);
      expect(planDisabled()).toBe(false);

      commitField(dateField, '2026-10-30', '');
      await flushPromises();
      expect(timeField.hasAttribute('invalid')).toBe(true);
      expect(timeField.getAttribute('unmet')).toBe(
        timeField.parentElement!.querySelector('nldd-validation-item')!.id,
      );
      // A minute ahead, rounded up: the backend refuses anything sooner.
      expect(timeItem(timeField)).toBe('Vul een tijd in vanaf 14:33');
      expect(planDisabled()).toBe(true);
      actionButton(/^Plannen/)!.click();
      await flushPromises();
      expect(wrapper.emitted('select')).toBeFalsy();

      commitField(dateField, '2026-10-31', '');
      await flushPromises();
      expect(timeField.hasAttribute('invalid')).toBe(false);
      expect(timeItem(timeField)).toBe('');

      commitField(dateField, '2026-10-30', '');
      commitField(timeField, '14:33', '');
      await flushPromises();
      expect(timeField.hasAttribute('invalid')).toBe(false);
      actionButton(/^Plannen/)!.click();
      await flushPromises();
      expect(wrapper.emitted('select')![0][0]).toBe(new Date(2026, 9, 30, 14, 33).toISOString());

      wrapper.unmount();
    });

    it('checks the clock again on submit', async () => {
      const wrapper = mount(TimePresetPicker, {
        props: { presets, submitLabel: 'Plannen' },
        attachTo: document.body,
      });
      await openCustom();
      const timeField = document.querySelector('[role="dialog"] nldd-time-field') as HTMLElement;
      const dateField = document.querySelector('[role="dialog"] nldd-date-field') as HTMLElement;
      commitField(dateField, '2026-10-30', '');
      commitField(timeField, '14:40', '');
      await flushPromises();
      expect(planDisabled()).toBe(false);

      // The popover stayed open while 14:40 came within a minute.
      vi.setSystemTime(new Date(2026, 9, 30, 14, 39, 30));
      actionButton(/^Plannen/)!.click();
      await flushPromises();
      expect(wrapper.emitted('select')).toBeFalsy();
      expect(timeItem(timeField)).toBe('Vul een tijd in vanaf 14:41');
      expect(planDisabled()).toBe(true);

      wrapper.unmount();
    });
  });

  it('shows far-future hint in submit button label when date is >60 days ahead', async () => {
    // ~120 dagen vooruit, ruim boven de 60-dagen-drempel.
    const farFuture = new Date(Date.now() + 120 * 86_400_000);
    const wrapper = mount(TimePresetPicker, {
      props: { presets, customDefault: farFuture, submitLabel: 'Plannen' },
      attachTo: document.body,
    });

    const selfChoose = actionButton('Zelf kiezen…');
    selfChoose!.click();
    await wrapper.vm.$nextTick();

    expect(actionButton(/^Plannen \(over \d+ dagen\)$/)).toBeTruthy();

    wrapper.unmount();
  });

  // Regression test: menu must be a direct child of <body> (via Teleport), not
  // nested inside any card wrapper. This prevents overflow:hidden clipping by
  // NLDD card's inner shadow-DOM (see: BubbleMenuButton + NLDD-card bug).
  it('renders menu as a direct child of body (Teleport - no overflow clip)', async () => {
    // Wrap the component in a div with overflow:hidden to simulate NLDD-card.
    const container = document.createElement('div');
    container.style.overflow = 'hidden';
    container.style.height = '50px';
    document.body.appendChild(container);

    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      attachTo: container,
    });

    const menu = document.querySelector('[role="dialog"]');
    expect(menu).toBeTruthy();
    // The menu must NOT be a descendant of the overflow:hidden container.
    expect(container.contains(menu)).toBe(false);
    // The menu must be a direct child of body (Teleport target).
    expect(document.body.contains(menu)).toBe(true);

    wrapper.unmount();
    document.body.removeChild(container);
  });

  it('Escape inside the date input goes back to presets without closing the menu', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      attachTo: document.body,
    });

    const selfChoose = actionButton('Zelf kiezen…');
    selfChoose!.click();
    await wrapper.vm.$nextTick();

    expect(document.querySelector('[role="dialog"] nldd-date-field')).toBeTruthy();
    // Vue drops an event another listener already saw in the millisecond this
    // one was attached, so the clock has to move on after the mount.
    vi.setSystemTime(Date.now() + 1000);
    const dateField = document.querySelector('[role="dialog"] nldd-date-field') as HTMLElement;
    dateField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();

    // Back to presets view.
    expect(document.querySelector('[role="dialog"] nldd-date-field')).toBeNull();
    expect(actionButton('Preset A')).toBeTruthy();
    // Menu stays open.
    expect(wrapper.emitted('close')).toBeFalsy();

    wrapper.unmount();
    vi.useRealTimers();
  });

  it('renders the before slot in both views, and nothing when it is not passed', async () => {
    const bare = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });
    expect(document.querySelector('[role="dialog"] [data-test-before]')).toBeNull();
    bare.unmount();

    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      slots: { before: '<p data-test-before>Bestemming</p>' },
      attachTo: document.body,
    });
    expect(document.querySelector('[role="dialog"] [data-test-before]')).toBeTruthy();

    actionButton('Zelf kiezen…')!.click();
    await wrapper.vm.$nextTick();

    // Still there in the custom view, so a choice made above does not vanish.
    expect(document.querySelector('[role="dialog"] nldd-date-field')).toBeTruthy();
    expect(document.querySelector('[role="dialog"] [data-test-before]')).toBeTruthy();

    wrapper.unmount();
  });

  it('labels the presets group when groupLabel is set, and omits it otherwise', async () => {
    const bare = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });
    expect(document.querySelector('[role="dialog"] [role="group"]')).toBeNull();
    bare.unmount();

    const wrapper = mount(TimePresetPicker, {
      props: { presets, groupLabel: 'Inplannen' },
      slots: { 'group-before': '<p data-test-group-before>checkbox</p>' },
      attachTo: document.body,
    });
    const group = document.querySelector('[role="dialog"] [role="group"]');
    expect(group).toBeTruthy();
    const heading = document.getElementById(group!.getAttribute('aria-labelledby')!);
    expect(heading?.textContent).toBe('Inplannen');
    // group-before slot content sits above the presets, both inside the group.
    expect(group!.querySelector('[data-test-group-before]')).toBeTruthy();
    expect(group!.querySelector('[data-menu-item]')).toBeTruthy();

    wrapper.unmount();
  });

  // nldd-popover does the positioning, the outside click, Escape and the focus
  // itself; the stub does none of it, so these tests fire its `close`.
  const popover = () =>
    document.querySelector('nldd-popover') as HTMLElement & { anchorElement: Element | null; open: boolean };
  const firePopoverClose = () => popover().dispatchEvent(new CustomEvent('close'));
  const pointer = (type: string, target: EventTarget) =>
    target.dispatchEvent(new Event(type, { bubbles: true, composed: true }));

  it.each([
    ['above', 'top-start'],
    ['below-left', 'bottom-start'],
    ['below-right', 'bottom-end'],
  ] as const)('opens an nldd-popover on its trigger, %s as %s', async (anchor, placement) => {
    const trigger = document.createElement('button');
    const wrapper = mount(TimePresetPicker, {
      props: { presets, anchor, triggerRef: trigger },
      attachTo: document.body,
    });
    expect(popover().open).toBe(true);
    expect(popover().anchorElement).toBe(trigger);
    expect(popover().getAttribute('role')).toBe('dialog');
    expect(popover().getAttribute('accessible-label')).toBe('Plannen');
    expect(popover().getAttribute('placement')).toBe(placement);

    const other = document.createElement('button');
    await wrapper.setProps({ triggerRef: other });
    expect(popover().anchorElement).toBe(other);
    await wrapper.setProps({ triggerRef: null });
    expect(popover().anchorElement).toBeNull();
    wrapper.unmount();
  });

  it('reports the close of the popover', () => {
    const wrapper = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });
    firePopoverClose();
    expect(wrapper.emitted('close')).toHaveLength(1);
    wrapper.unmount();
  });

  it('leaves Escape in the presets view to the popover', () => {
    const wrapper = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    popover().dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    wrapper.unmount();
  });

  describe('pressing the trigger while open', () => {
    let trigger: HTMLElement;
    beforeEach(() => {
      vi.useFakeTimers();
      trigger = document.createElement('button');
      document.body.appendChild(trigger);
    });
    afterEach(() => {
      vi.useRealTimers();
      trigger.remove();
    });
    const open = () =>
      mount(TimePresetPicker, { props: { presets, triggerRef: trigger }, attachTo: document.body });

    it('holds the close back for a late click, so the parent toggle does not reopen it', async () => {
      const parent = mount(defineComponent({
        components: { TimePresetPicker },
        data: () => ({ shown: true, presets, trigger }),
        template: '<TimePresetPicker v-if="shown" :presets="presets" :trigger-ref="trigger" @close="shown = false" />',
      }), { attachTo: document.body });
      trigger.addEventListener('click', () => { parent.vm.shown = !parent.vm.shown; });
      pointer('pointerdown', trigger);
      firePopoverClose();
      pointer('pointerup', trigger);
      vi.advanceTimersByTime(300);
      expect(parent.vm.shown).toBe(true);
      trigger.click();
      await parent.vm.$nextTick();
      vi.runAllTimers();
      expect(parent.vm.shown).toBe(false);
      parent.unmount();
    });

    it('closes by itself on a trigger that does not toggle', () => {
      const wrapper = open();
      pointer('pointerdown', trigger);
      pointer('pointerup', trigger);
      trigger.click();
      vi.runAllTimers();
      expect(wrapper.emitted('close')).toHaveLength(1);
      wrapper.unmount();
    });

    it('still closes when the press slid off the trigger', () => {
      const wrapper = open();
      pointer('pointerdown', trigger);
      firePopoverClose();
      pointer('pointerup', document.body);
      expect(wrapper.emitted('close')).toBeUndefined();
      vi.runAllTimers();
      expect(wrapper.emitted('close')).toHaveLength(1);
      wrapper.unmount();
    });

    it('reports nothing when the popover stayed open', () => {
      const wrapper = open();
      pointer('pointerdown', trigger);
      pointer('pointercancel', trigger);
      vi.runAllTimers();
      expect(wrapper.emitted('close')).toBeUndefined();
      wrapper.unmount();
    });

    it('reports a press anywhere else right away', () => {
      const wrapper = open();
      pointer('pointerdown', document.body);
      firePopoverClose();
      expect(wrapper.emitted('close')).toHaveLength(1);
      pointer('pointerup', document.body);
      vi.runAllTimers();
      expect(wrapper.emitted('close')).toHaveLength(1);
      wrapper.unmount();
    });
  });

  it('hands focus back when it is removed while open, unless the user moved it', () => {
    const before = document.createElement('button');
    const elsewhere = document.createElement('input');
    document.body.append(before, elsewhere);

    before.focus();
    const first = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });
    popover().focus();
    first.unmount();
    expect(document.activeElement).toBe(before);

    const second = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });
    elsewhere.focus();
    second.unmount();
    expect(document.activeElement).toBe(elsewhere);

    // Opened from a menu item that is gone by now: the trigger takes it.
    elsewhere.blur();
    const third = mount(TimePresetPicker, {
      props: { presets, triggerRef: before },
      attachTo: document.body,
    });
    popover().focus();
    third.unmount();
    expect(document.activeElement).toBe(before);

    before.remove();
    elsewhere.remove();
  });

  it('leaves a plain button announced as opening a dialog, and an nldd-button alone', () => {
    for (const [tag, expected] of [['button', 'dialog'], ['nldd-button', null]] as const) {
      const trigger = document.createElement(tag);
      const wrapper = mount(TimePresetPicker, {
        props: { presets, triggerRef: trigger },
        attachTo: document.body,
      });
      wrapper.unmount();
      expect(trigger.getAttribute('aria-haspopup')).toBe(expected);
      expect(trigger.getAttribute('aria-expanded')).toBe(expected && 'false');
    }
  });

  it('counts as an open overlay, so document-level shortcuts stop firing underneath', () => {
    expect(isOverlayOpen()).toBe(false);
    expect(isNestedOverlayOpen()).toBe(false);
    const wrapper = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });
    expect(isOverlayOpen()).toBe(true);
    expect(isNestedOverlayOpen()).toBe(true);
    wrapper.unmount();
    expect(isOverlayOpen()).toBe(false);
  });

  describe('the typed date and time', () => {
    const field = (tag: string) => document.querySelector(`nldd-${tag}-field`) as HTMLElement;

    it('goes to the parent on each good entry, and comes back through `moment`', async () => {
      const wrapper = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });
      await openCustom();
      commitField(field('date'), '2099-12-31', '');
      commitField(field('time'), '16:45', '');
      // A rejected entry reads '' and must not wipe the last good one.
      commitField(field('time'), '', 'Vul een tijd in als uu:mm');
      expect(wrapper.emitted('update:moment')).toEqual([
        [{ date: '2099-12-31', time: '08:00' }],
        [{ date: '2099-12-31', time: '16:45' }],
      ]);
      wrapper.unmount();

      const again = mount(TimePresetPicker, {
        props: { presets, moment: { date: '2099-12-31', time: '16:45' } },
        attachTo: document.body,
      });
      await openCustom();
      expect(field('date').getAttribute('value')).toBe('2099-12-31');
      expect(field('time').getAttribute('value')).toBe('16:45');
      again.unmount();
    });

    it('is dropped once a time is picked, and on the clear action', () => {
      const onClick = vi.fn();
      const wrapper = mount(TimePresetPicker, {
        props: {
          presets,
          moment: { date: '2099-12-31', time: '16:45' },
          clearAction: { label: 'Pop!', onClick },
        },
        attachTo: document.body,
      });
      actionButton('Preset A')!.click();
      actionButton('Pop!')!.click();
      expect(onClick).toHaveBeenCalledOnce();
      expect(wrapper.emitted('update:moment')).toEqual([[undefined], [undefined]]);
      wrapper.unmount();
    });
  });
});
