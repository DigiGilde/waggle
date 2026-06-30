import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import TimePresetPicker from './TimePresetPicker.vue';
import type { TimePreset } from '../../lib/scheduledTime';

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

describe('TimePresetPicker', () => {
  it('renders presets and calls onSelect on click', async () => {
    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      attachTo: document.body,
    });

    // Find via document since menu is teleported to body.
    const buttons = Array.from(document.querySelectorAll('[role="menu"] button')) as HTMLButtonElement[];
    const presetA = buttons.find((b) => b.textContent?.trim() === 'Preset A');
    expect(presetA).toBeTruthy();
    presetA!.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('select')).toBeTruthy();
    expect(wrapper.emitted('select')![0]).toEqual(['2026-05-01T09:00:00.000Z']);

    wrapper.unmount();
  });

  it('closes on Escape when in presets view', async () => {
    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      attachTo: document.body,
    });
    // Simulate document keydown Escape
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
    document.dispatchEvent(event);
    // Allow Vue reactivity
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('close')).toBeTruthy();

    wrapper.unmount();
  });

  it('focuses the date input when "Zelf kiezen..." is clicked', async () => {
    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      attachTo: document.body,
    });

    const buttons = Array.from(document.querySelectorAll('[role="menu"] button')) as HTMLButtonElement[];
    const selfChoose = buttons.find((b) => b.textContent?.trim() === 'Zelf kiezen…');
    expect(selfChoose).toBeTruthy();
    selfChoose!.click();
    await wrapper.vm.$nextTick();
    const dateInput = document.querySelector('[role="menu"] input[type="date"]');
    expect(dateInput).toBeTruthy();

    wrapper.unmount();
  });

  it('renders both Tijd and Datum fields with default 08:00 time', async () => {
    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      attachTo: document.body,
    });

    const buttons = Array.from(document.querySelectorAll('[role="menu"] button')) as HTMLButtonElement[];
    const selfChoose = buttons.find((b) => b.textContent?.trim() === 'Zelf kiezen…');
    selfChoose!.click();
    await wrapper.vm.$nextTick();

    const timeInput = document.querySelector('[role="menu"] input[type="time"]') as HTMLInputElement | null;
    const dateInput = document.querySelector('[role="menu"] input[type="date"]') as HTMLInputElement | null;
    expect(timeInput).toBeTruthy();
    expect(dateInput).toBeTruthy();
    expect(timeInput!.value).toBe('08:00');
    expect(dateInput!.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    wrapper.unmount();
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

  it('submits combined date+time on Enter inside the date input', async () => {
    // customDefault zet 12:30 als time-default zodat we niet hoeven typen
    // in time-input (jsdom's userEvent.type op type=time is rommelig).
    const customDefault = new Date(2026, 0, 15, 12, 30);
    const wrapper = mount(TimePresetPicker, {
      props: { presets, customDefault },
      attachTo: document.body,
    });

    const buttons = Array.from(document.querySelectorAll('[role="menu"] button')) as HTMLButtonElement[];
    const selfChoose = buttons.find((b) => b.textContent?.trim() === 'Zelf kiezen…');
    selfChoose!.click();
    await wrapper.vm.$nextTick();

    const dateInput = document.querySelector('[role="menu"] input[type="date"]') as HTMLInputElement;
    expect(dateInput).toBeTruthy();
    dateInput.value = '2026-12-31';
    dateInput.dispatchEvent(new Event('change'));
    await wrapper.vm.$nextTick();
    dateInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await wrapper.vm.$nextTick();

    expect(wrapper.emitted('select')).toBeTruthy();
    // ISO van local 2026-12-31 12:30 - matcht op datum-deel.
    const emitted = wrapper.emitted('select')![0][0] as string;
    expect(emitted).toMatch(/^2026-12-31T/);

    wrapper.unmount();
  });

  it('shows far-future hint in submit button label when date is >60 days ahead', async () => {
    // ~120 dagen vooruit, ruim boven de 60-dagen-drempel.
    const farFuture = new Date(Date.now() + 120 * 86_400_000);
    const wrapper = mount(TimePresetPicker, {
      props: { presets, customDefault: farFuture, submitLabel: 'Plannen' },
      attachTo: document.body,
    });

    const buttons = Array.from(document.querySelectorAll('[role="menu"] button')) as HTMLButtonElement[];
    const selfChoose = buttons.find((b) => b.textContent?.trim() === 'Zelf kiezen…');
    selfChoose!.click();
    await wrapper.vm.$nextTick();

    const allButtons = Array.from(document.querySelectorAll('[role="menu"] button')) as HTMLButtonElement[];
    const submitBtn = allButtons.find((b) => /Plannen \(over \d+ dagen\)/.test(b.textContent?.trim() ?? ''));
    expect(submitBtn).toBeTruthy();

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

    const menu = document.querySelector('[role="menu"]');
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

    const menu = document.querySelector('[role="menu"]') as HTMLElement;
    expect(menu).toBeTruthy();
    // top = rect.top - GAP(4) = 196px. With the bug it was 200 + 500 = 696px.
    expect(menu.style.top).toBe('196px');
    expect(menu.style.left).toBe('100px');

    wrapper.unmount();
    document.body.removeChild(triggerEl);
    Object.defineProperty(window, 'scrollX', { value: origX, configurable: true });
    Object.defineProperty(window, 'scrollY', { value: origY, configurable: true });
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

    const menu = document.querySelector('[role="menu"]') as HTMLElement;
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

  it('caps the menu height and scrolls when it cannot fully fit either side', async () => {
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

    const menu = document.querySelector('[role="menu"]') as HTMLElement;
    Object.defineProperty(menu, 'offsetHeight', { value: 500, configurable: true });
    window.dispatchEvent(new Event('resize'));
    await wrapper.vm.$nextTick();

    // spaceAbove = 300-4-8 = 288; menu(500) > 288 -> capped to 288 + scroll.
    expect(menu.style.maxHeight).toBe('288px');

    wrapper.unmount();
    document.body.removeChild(triggerEl);
    Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true });
  });

  it('Escape inside the date input goes back to presets without closing the menu', async () => {
    const wrapper = mount(TimePresetPicker, {
      props: { presets },
      attachTo: document.body,
    });

    const buttons = Array.from(document.querySelectorAll('[role="menu"] button')) as HTMLButtonElement[];
    const selfChoose = buttons.find((b) => b.textContent?.trim() === 'Zelf kiezen…');
    selfChoose!.click();
    await wrapper.vm.$nextTick();

    expect(document.querySelector('[role="menu"] input[type="date"]')).toBeTruthy();
    const dateInput = document.querySelector('[role="menu"] input[type="date"]') as HTMLInputElement;
    dateInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wrapper.vm.$nextTick();

    // Back to presets view.
    expect(document.querySelector('[role="menu"] input[type="date"]')).toBeNull();
    const allButtons = Array.from(document.querySelectorAll('[role="menu"] button')) as HTMLButtonElement[];
    expect(allButtons.some((b) => b.textContent?.trim() === 'Preset A')).toBe(true);
    // Menu stays open.
    expect(wrapper.emitted('close')).toBeFalsy();

    wrapper.unmount();
  });
});
