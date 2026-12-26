import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import TimePresetPicker from './TimePresetPicker.vue';
import type { TimePreset } from '../../lib/scheduledTime';
import { isOverlayOpen } from '../../stores/overlayHost';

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

  it('moves into the preset list with an Arrow key, and leaves the keys inside it to nldd-list', async () => {
    const wrapper = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });
    const root = document.querySelector('[role="dialog"]') as HTMLElement;
    const items = Array.from(
      document.querySelectorAll('[role="dialog"] [data-menu-item]'),
    ) as HTMLElement[];
    // Preset A, Preset B, "Zelf kiezen…".
    expect(items.length).toBe(3);

    const press = (key: string) =>
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });

    root.dispatchEvent(press('ArrowDown'));
    expect(document.activeElement).toBe(items[0]);
    root.focus();
    root.dispatchEvent(press('ArrowUp'));
    expect(document.activeElement).toBe(items[2]);

    // The list cancels a key it handled.
    const handled = press('ArrowDown');
    handled.preventDefault();
    root.dispatchEvent(handled);
    expect(document.activeElement).toBe(items[2]);

    wrapper.unmount();
  });

  it('leaves Arrow keys to a form control in the before slot', async () => {
    // The destination radios live in #before and share one name, so Tab only
    // ever reaches the checked one - arrows are the sole native way to pick the
    // other. Roving over the presets would cancel them and steal the focus,
    // leaving the choice unreachable by keyboard (WCAG 2.1.1).
    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      slots: {
        before:
          '<nldd-radio-button-field value="thread" checked tabindex="0" data-test-radio></nldd-radio-button-field>' +
          '<nldd-radio-button-field value="channel" tabindex="-1"></nldd-radio-button-field>',
      },
      attachTo: document.body,
    });
    const root = document.querySelector('[role="dialog"]') as HTMLElement;
    const radio = document.querySelector('[data-test-radio]') as HTMLElement;
    radio.focus();

    const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    radio.dispatchEvent(ev);

    expect(ev.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(radio);

    // An arrow from outside a control still enters the preset list.
    const items = Array.from(
      document.querySelectorAll('[role="dialog"] [data-menu-item]'),
    ) as HTMLElement[];
    root.focus();
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(items[0]);

    wrapper.unmount();
  });

  it('closes on Escape when in presets view (handled on the popover root)', async () => {
    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      attachTo: document.body,
    });
    // Escape is now caught on the popover root, not on document: dispatch it there.
    const root = document.querySelector('[role="dialog"]')!;
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('close')).toBeTruthy();

    wrapper.unmount();
  });

  it('is a dialog (not a menu) and returns focus to the trigger on close', async () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    const wrapper = mount(TimePresetPicker, {
      props: { presets, triggerRef: trigger },
      attachTo: document.body,
    });
    // Focus entered the dialog on open (the trap focuses the root).
    const root = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(root).toBeTruthy();
    expect(root.getAttribute('aria-label')).toBe('Plannen');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(root);

    wrapper.unmount();
    // Focus is restored to the trigger the popover was opened from.
    expect(document.activeElement).toBe(trigger);
    document.body.removeChild(trigger);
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
    // defeat the trap and Escape). Without the fix, activeElement is <body>.
    expect(document.activeElement).toBe(root);
    wrapper.unmount();
  });

  it('Escape on the dialog closes it without reaching a document listener', async () => {
    const docSpy = vi.fn();
    document.addEventListener('keydown', docSpy);
    const wrapper = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });

    const root = document.querySelector('[role="dialog"]')!;
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    root.dispatchEvent(ev);
    await wrapper.vm.$nextTick();

    expect(wrapper.emitted('close')).toBeTruthy();
    // stopPropagation keeps the surrounding modal's document Escape listener from
    // also firing - one Escape closes one layer.
    expect(docSpy).not.toHaveBeenCalled();
    // A native <dialog> around the popover (the card modal) ignores
    // stopPropagation on its close request; only a cancelled keydown keeps it open.
    expect(ev.defaultPrevented).toBe(true);

    document.removeEventListener('keydown', docSpy);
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

    wrapper.unmount();
    expect(dateField!.compareDocumentPosition(timeField!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('closes on outside-click but not when clicking the triggerRef element', async () => {
    const triggerEl = document.createElement('button');
    triggerEl.textContent = 'trigger';
    document.body.appendChild(triggerEl);

    const wrapper = mount(TimePresetPicker, {
      props: { presets, triggerRef: triggerEl },
      attachTo: document.body,
    });

    // Click on the trigger - should NOT emit close.
    triggerEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('close')).toBeFalsy();

    // Click somewhere outside the menu - should emit close.
    const outside = document.createElement('div');
    document.body.appendChild(outside);
    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('close')).toBeTruthy();

    document.body.removeChild(triggerEl);
    document.body.removeChild(outside);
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

  // Regression: the menu is position:fixed, so it must be placed at the
  // trigger's VIEWPORT rect (getBoundingClientRect), never offset by
  // window.scrollY/scrollX. Adding the scroll offset put the menu off-screen
  // whenever the page was scrolled (e.g. a long card in the detail modal).
  it('positions the above-menu at the trigger viewport rect, ignoring page scroll', async () => {
    const triggerEl = document.createElement('button');
    triggerEl.getBoundingClientRect = () =>
      ({ top: 200, bottom: 230, left: 100, right: 140, width: 40, height: 30, x: 100, y: 200, toJSON() {} }) as DOMRect;
    document.body.appendChild(triggerEl);

    const origX = window.scrollX;
    const origY = window.scrollY;
    Object.defineProperty(window, 'scrollX', { value: 0, configurable: true });
    Object.defineProperty(window, 'scrollY', { value: 500, configurable: true });

    const wrapper = mount(TimePresetPicker, {
      props: { presets, anchor: 'above' as const, triggerRef: triggerEl },
      attachTo: document.body,
    });
    await wrapper.vm.$nextTick();

    const menu = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(menu).toBeTruthy();
    // top = rect.top - GAP(4) = 196px. With the bug it was 200 + 500 = 696px.
    expect(menu.style.top).toBe('196px');
    expect(menu.style.left).toBe('100px');

    wrapper.unmount();
    document.body.removeChild(triggerEl);
    Object.defineProperty(window, 'scrollX', { value: origX, configurable: true });
    Object.defineProperty(window, 'scrollY', { value: origY, configurable: true });
  });

  it('opens a below-left menu downward from the left edge of its trigger', async () => {
    const triggerEl = document.createElement('button');
    triggerEl.getBoundingClientRect = () =>
      ({ top: 200, bottom: 230, left: 100, right: 240, width: 140, height: 30, x: 100, y: 200, toJSON() {} }) as DOMRect;
    document.body.appendChild(triggerEl);

    const wrapper = mount(TimePresetPicker, {
      props: { presets, anchor: 'below-left' as const, triggerRef: triggerEl },
      attachTo: document.body,
    });
    await wrapper.vm.$nextTick();

    const menu = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(menu.style.left).toBe('100px');
    expect(menu.style.right).toBe('');
    expect(menu.style.top).toBe('234px'); // rect.bottom + GAP(4)

    wrapper.unmount();
    document.body.removeChild(triggerEl);
  });

  // Regression: a menu opened near the bottom edge ran off-screen and could
  // not be scrolled to (position:fixed). It must flip upward when there is not
  // enough room below and more room above.
  it('flips a below-right menu upward when it would overflow the bottom', async () => {
    const triggerEl = document.createElement('button');
    triggerEl.getBoundingClientRect = () =>
      ({ top: 700, bottom: 730, left: 100, right: 140, width: 40, height: 30, x: 100, y: 700, toJSON() {} }) as DOMRect;
    document.body.appendChild(triggerEl);
    Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true });

    const wrapper = mount(TimePresetPicker, {
      props: { presets, anchor: 'below-right' as const, triggerRef: triggerEl },
      attachTo: document.body,
    });
    await wrapper.vm.$nextTick();

    const menu = document.querySelector('[role="dialog"]') as HTMLElement;
    // jsdom computes no layout (offsetHeight === 0); force a tall menu so the
    // viewport-fit logic has something to flip.
    Object.defineProperty(menu, 'offsetHeight', { value: 400, configurable: true });
    window.dispatchEvent(new Event('resize')); // re-runs reposition()
    await wrapper.vm.$nextTick();

    // spaceBelow ~26px < menu(400); spaceAbove ~688px -> opens upward.
    expect(menu.style.transform).toBe('translateY(-100%)');
    expect(menu.style.top).toBe('696px'); // rect.top - GAP(4)

    wrapper.unmount();
    document.body.removeChild(triggerEl);
  });

  it('covers the trigger when neither side fits, and caps at the window height', async () => {
    const triggerEl = document.createElement('button');
    triggerEl.getBoundingClientRect = () =>
      ({ top: 300, bottom: 330, left: 100, right: 140, width: 40, height: 30, x: 100, y: 300, toJSON() {} }) as DOMRect;
    document.body.appendChild(triggerEl);
    Object.defineProperty(window, 'innerHeight', { value: 400, configurable: true });

    const wrapper = mount(TimePresetPicker, {
      props: { presets, anchor: 'below-right' as const, triggerRef: triggerEl },
      attachTo: document.body,
    });
    await wrapper.vm.$nextTick();

    const menu = document.querySelector('[role="dialog"]') as HTMLElement;
    Object.defineProperty(menu, 'offsetHeight', { value: 500, configurable: true });
    window.dispatchEvent(new Event('resize'));
    await wrapper.vm.$nextTick();

    // Opens upward (288px above, 62px below); 500 exceeds the 400px window too,
    // so it fills the window minus both margins and scrolls.
    expect(menu.style.top).toBe('8px');
    expect(menu.style.transform).toBe('');
    expect(menu.style.maxHeight).toBe('384px');

    wrapper.unmount();
    document.body.removeChild(triggerEl);
    Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true });
  });

  it('fits again when the panel grows after mount, as NLDD controls render late', async () => {
    let grow = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          grow = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const triggerEl = document.createElement('button');
    triggerEl.getBoundingClientRect = () =>
      ({ top: 500, bottom: 530, left: 100, right: 140, width: 40, height: 30, x: 100, y: 500, toJSON() {} }) as DOMRect;
    document.body.appendChild(triggerEl);

    const wrapper = mount(TimePresetPicker, {
      props: { presets, anchor: 'below-right' as const, triggerRef: triggerEl },
      attachTo: document.body,
    });
    const menu = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(menu.style.top).toBe('534px');

    Object.defineProperty(menu, 'offsetHeight', { value: 400, configurable: true });
    grow();
    expect(menu.style.transform).toBe('translateY(-100%)');

    wrapper.unmount();
    document.body.removeChild(triggerEl);
    vi.unstubAllGlobals();
  });

  // Regression: the capture-phase scroll listener also caught the capped menu's
  // own scroll, and reposition() clears max-height first, which snapped the
  // menu back to its top: the last items could not be scrolled to.
  it('lets a capped menu scroll without re-running the fit, but still follows the page', async () => {
    const triggerEl = document.createElement('button');
    triggerEl.getBoundingClientRect = () =>
      ({ top: 300, bottom: 330, left: 100, right: 140, width: 40, height: 30, x: 100, y: 300, toJSON() {} }) as DOMRect;
    document.body.appendChild(triggerEl);
    Object.defineProperty(window, 'innerHeight', { value: 400, configurable: true });

    const wrapper = mount(TimePresetPicker, {
      props: { presets, anchor: 'below-right' as const, triggerRef: triggerEl },
      attachTo: document.body,
    });
    await wrapper.vm.$nextTick();

    const menu = document.querySelector('[role="dialog"]') as HTMLElement;
    Object.defineProperty(menu, 'offsetHeight', { value: 500, configurable: true });
    window.dispatchEvent(new Event('resize'));
    await wrapper.vm.$nextTick();
    expect(menu.style.maxHeight).toBe('384px');

    // A fit that ran now would drop the cap, so the cap shows whether it ran.
    Object.defineProperty(menu, 'offsetHeight', { value: 100, configurable: true });
    menu.dispatchEvent(new Event('scroll'));
    expect(menu.style.maxHeight).toBe('384px');

    document.dispatchEvent(new Event('scroll'));
    expect(menu.style.maxHeight).toBe('');

    wrapper.unmount();
    document.body.removeChild(triggerEl);
    Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true });
  });

  // Pins the fix for the 'b' shortcut hazard: opening this popover from a
  // card row moves focus outside the row's DOM, so isOverlayOpen()'s stack
  // does not see it - but aria-modal="true" on the root feeds its DOM-query
  // fallback, so document-level shortcuts (including a second 'b'/'v'/'c')
  // stay blocked for as long as the popover is mounted.
  it('counts as an open overlay via aria-modal, blocking document-level shortcuts while open', async () => {
    expect(isOverlayOpen()).toBe(false);
    const wrapper = mount(TimePresetPicker, { props: { presets }, attachTo: document.body });
    const root = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(root.getAttribute('aria-modal')).toBe('true');
    expect(isOverlayOpen()).toBe(true);

    wrapper.unmount();
    expect(isOverlayOpen()).toBe(false);
  });

  it('Escape inside the date input goes back to presets without closing the menu', async () => {
    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      attachTo: document.body,
    });

    const selfChoose = actionButton('Zelf kiezen…');
    selfChoose!.click();
    await wrapper.vm.$nextTick();

    expect(document.querySelector('[role="dialog"] nldd-date-field')).toBeTruthy();
    const dateField = document.querySelector('[role="dialog"] nldd-date-field') as HTMLElement;
    dateField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wrapper.vm.$nextTick();

    // Back to presets view.
    expect(document.querySelector('[role="dialog"] nldd-date-field')).toBeNull();
    expect(actionButton('Preset A')).toBeTruthy();
    // Menu stays open.
    expect(wrapper.emitted('close')).toBeFalsy();

    wrapper.unmount();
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
});
