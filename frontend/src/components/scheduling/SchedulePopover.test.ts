import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';

import SchedulePopover from './SchedulePopover.vue';
import { SCHEDULE_ONLY } from '../composer/replyTarget';
import { isOverlayOpen } from '../../stores/overlayHost';

// TimePresetPicker teleports to <body>, so everything is queried through the
// document rather than through the wrapper.
function panel(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!el) throw new Error('panel not rendered');
  return el;
}

// The controls are NLDD stubs here: their label sits in an attribute.
function preset(label: string): HTMLElement {
  const el = panel()
    .querySelector(`nldd-text-cell[text="${label}"]`)
    ?.closest<HTMLElement>('[data-menu-item]');
  if (!el) throw new Error(`no preset ${label}`);
  return el;
}

function firstPreset(): HTMLElement {
  const el = panel().querySelector<HTMLElement>('[data-menu-item]');
  if (!el) throw new Error('no preset rendered');
  return el;
}

// By label, not by position: the two checkboxes now sit in different blocks of
// the panel, so their DOM order is not part of what these tests assert.
function checkbox(label: RegExp): HTMLElement {
  const el = Array.from(panel().querySelectorAll<HTMLElement>('nldd-checkbox-field')).find((c) =>
    label.test(c.getAttribute('label') ?? ''),
  );
  if (!el) throw new Error(`no checkbox matching ${label}`);
  return el;
}

function tick(el: HTMLElement) {
  el.dispatchEvent(new CustomEvent('change', { detail: { checked: true, value: '' }, bubbles: true }));
}

function abortCheckbox(): HTMLElement {
  return checkbox(/thread verandert/i);
}

function markDoneCheckbox(): HTMLElement {
  return checkbox(/Markeer kaart/i);
}

function radios(): HTMLElement[] {
  return Array.from(panel().querySelectorAll<HTMLElement>('nldd-radio-button-field'));
}

const CARD_OPTIONS = {
  destination: true,
  abortOnThreadChange: true,
  completion: 'voltooid',
} as const;

function mountPopover(props: Record<string, unknown> = {}) {
  return mount(SchedulePopover, {
    props: {
      channelTarget: { kind: 'channel', name: 'algemeen' },
      options: CARD_OPTIONS,
      ...props,
    },
    attachTo: document.body,
  });
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('SchedulePopover', () => {
  it('emits the ticked abort-on-thread-change for a thread reply', async () => {
    const w = mountPopover();

    tick(abortCheckbox());
    firstPreset().click();
    await w.vm.$nextTick();

    expect(w.emitted('schedule')?.[0][0]).toMatchObject({ abortOnThreadChange: true });
  });

  it('forces abort-on-thread-change to false for a channel post, even once ticked', async () => {
    // The checkbox is disabled for a channel post, but a destination switched
    // after ticking it would otherwise carry a stale true into the payload -
    // and that value becomes a backend field.
    const w = mountPopover();
    tick(abortCheckbox());
    await w.setProps({ destination: 'channel' });

    expect(abortCheckbox().hasAttribute('disabled')).toBe(true);
    firstPreset().click();
    await w.vm.$nextTick();

    expect(w.emitted('schedule')?.[0][0]).toMatchObject({ abortOnThreadChange: false });
  });

  it('disables the option for a channel post', () => {
    mountPopover({ destination: 'channel' });

    expect(abortCheckbox().hasAttribute('disabled')).toBe(true);
  });

  it('keeps the abort-checkbox hint identical whichever destination is picked', async () => {
    const w = mountPopover({ destination: 'thread' });
    const hint = () =>
      abortCheckbox().closest('nldd-form-field')!.getAttribute('help-text');

    const threadHint = hint();
    expect(threadHint).toContain('Uitgaande post');
    await w.setProps({ destination: 'channel' });

    expect(hint()).toBe(threadHint);
    w.unmount();
  });

  it('names the channel option after the channel', () => {
    mountPopover();
    expect(radios()[1].getAttribute('label')).toBe('In kanaal algemeen');
  });

  it('marks the current destination as checked', () => {
    mountPopover({ destination: 'channel' });
    expect(radios()[1].hasAttribute('checked')).toBe(true);
  });

  it('emits the picked destination', async () => {
    const w = mountPopover();
    // On the group, which carries the listener; the field's change bubbles to it.
    panel()
      .querySelector('nldd-radio-button-group')!
      .dispatchEvent(new CustomEvent('change', { detail: { checked: true, value: 'channel' } }));
    await w.vm.$nextTick();
    expect(w.emitted('update:destination')?.[0]).toEqual(['channel']);
  });

  it('falls back when the card has no channel', () => {
    mountPopover({ channelTarget: null });
    expect(radios()[1].getAttribute('label')).toBe('In het kanaal');
    expect(radios()[1].closest('nldd-form-field')!.getAttribute('help-text')).toBe(
      'Deze kaart heeft geen kanaal',
    );
    expect(radios()[1].hasAttribute('disabled')).toBe(true);
  });

  it('offers a known channel whose name has not arrived yet', () => {
    mountPopover({ channelTarget: { kind: 'channel', name: '' } });
    expect(radios()[1].getAttribute('label')).toBe('In het kanaal');
    expect(radios()[1].closest('nldd-form-field')!.hasAttribute('help-text')).toBe(false);
    expect(radios()[1].hasAttribute('disabled')).toBe(false);
  });

  it('labels the radio group', () => {
    mountPopover();
    const group = panel().querySelector('nldd-radio-button-group')!;
    const heading = document.getElementById(group.getAttribute('accessible-labeled-by')!);
    expect(heading?.textContent).toBe('Bestemming');
    expect(group.querySelectorAll('nldd-radio-button-field')).toHaveLength(2);
  });

  // The heading has to keep telling the truth: only the option that genuinely
  // modifies a scheduled send belongs under it.
  it('leaves only the abort-checkbox and the presets in the planning group', () => {
    mountPopover();
    const groups = panel().querySelectorAll('[role="group"]');
    expect(groups).toHaveLength(1);
    const planningGroup = groups[0];
    expect(planningGroup.contains(radios()[0])).toBe(false);
    const heading = document.getElementById(planningGroup.getAttribute('aria-labelledby')!);
    expect(heading?.textContent).toBe('Inplannen');
    expect(planningGroup.querySelectorAll('nldd-checkbox-field')).toHaveLength(1);
    expect(planningGroup.contains(abortCheckbox())).toBe(true);
    expect(planningGroup.contains(markDoneCheckbox())).toBe(false);
    expect(planningGroup.querySelector('[data-menu-item]')).toBeTruthy();
  });

  // It applies to "Verzend" too, so it may not sit under a heading that says
  // scheduling - nor inside the destination group, which it is not part of.
  it('puts the completion checkbox beside the destination, outside both groups', () => {
    mountPopover();
    const destinationGroup = panel().querySelector('nldd-radio-button-group')!;
    expect(destinationGroup.contains(markDoneCheckbox())).toBe(false);
    expect(markDoneCheckbox().getAttribute('label')).toBe(
      'Markeer kaart als voltooid na verzenden',
    );
  });

  it('says "gelezen" for a reading-list card', () => {
    mountPopover({ options: { ...CARD_OPTIONS, completion: 'gelezen' } });
    expect(markDoneCheckbox().getAttribute('label')).toBe('Markeer kaart als gelezen na verzenden');
  });

  // Owned by the composer now: the panel only reports the tick, so the value
  // survives a close/reopen and can reach the immediate send.
  it('reports a ticked completion box to the parent instead of keeping it', async () => {
    const w = mountPopover();
    tick(markDoneCheckbox());
    await w.vm.$nextTick();

    expect(w.emitted('update:markDoneOnSend')?.[0]).toEqual([true]);
  });

  it('renders the completion box from the prop and carries it into a schedule', async () => {
    const w = mountPopover({ markDoneOnSend: true });
    expect(markDoneCheckbox().hasAttribute('checked')).toBe(true);

    firstPreset().click();
    await w.vm.$nextTick();

    expect(w.emitted('schedule')?.[0][0]).toMatchObject({ markCardDoneOnSend: true });
  });

  it('unticks the abort-checkbox when the destination becomes a channel', async () => {
    // Not only forced out of the payload: a box that stays ticked while it is
    // disabled promises an abort that will never happen.
    const w = mountPopover();
    tick(abortCheckbox());
    // The render the click schedules has to land first: a user cannot switch
    // destination inside the same tick, and without it the vnode never holds
    // `true`, so there is nothing for the unticking patch to change.
    await w.vm.$nextTick();
    expect(abortCheckbox().hasAttribute('checked')).toBe(true);

    await w.setProps({ destination: 'channel' });

    expect(abortCheckbox().hasAttribute('checked')).toBe(false);
    w.unmount();
  });

  it('marks itself modal so single-key shortcuts stop firing underneath', () => {
    mountPopover();
    expect(panel().getAttribute('aria-modal')).toBe('true');
    expect(panel().getAttribute('aria-label')).toBe('Bestemming en planning');
    expect(isOverlayOpen()).toBe(true);
  });

  it('keeps the destination visible in the custom-date view', async () => {
    const w = mountPopover({ destination: 'channel' });
    preset('Zelf kiezen…').click();
    await w.vm.$nextTick();

    expect(panel().querySelector('nldd-date-field')).toBeTruthy();
    expect(radios()[1].hasAttribute('checked')).toBe(true);
  });

  it('offers no destination for a new message, which has no thread', () => {
    mountPopover({ options: SCHEDULE_ONLY });
    expect(radios()).toHaveLength(0);
    expect(panel().textContent).not.toContain('Bestemming');
    expect(panel().getAttribute('aria-label')).toBe('Plannen');
  });
});
