import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';

const { create, update } = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn() }));
vi.mock('../../api/statuses', () => ({
  useCreateStatus: () => ({ mutateAsync: create, isPending: ref(false) }),
  useUpdateStatus: () => ({ mutateAsync: update, isPending: ref(false) }),
}));
vi.mock('../Modal.vue', () => ({
  default: defineComponent({
    name: 'Modal',
    props: ['title', 'size'],
    emits: ['close'],
    setup: (_, { slots }) => () => h('div', [slots.default?.(), slots.actions?.()]),
  }),
}));
vi.mock('../composer/EmojiPicker.vue', () => ({
  default: defineComponent({ name: 'EmojiPicker', props: ['accountId'], emits: ['select', 'close'], setup: () => () => h('div') }),
}));
import type { AccountStatusResponse } from '../../types/api';
import { newStatusDraft, type StatusDraft } from './statusDraft';
import StatusDialog from './StatusDialog.vue';
import StatusForm from './StatusForm.vue';

const account = (id: string, over = {}) =>
  ({ id, label: `Server ${id}`, connected: true, status: 'ok', provider: 'mattermost', ...over }) as AccountStatusResponse;
const midnight = (day: number) => new Date(2026, 11, day).toISOString();
const NOW = new Date(2026, 11, 24, 12);

/** A planned one, unless `beginFixed` is given. */
function mountDialog(draft: Partial<StatusDraft> = {}, accounts = [account('a'), account('b')]) {
  const w = mount(StatusDialog, { props: { draft: { ...newStatusDraft(), beginFixed: false, noEnd: false, ...draft }, accounts } });
  const button = (text: string) =>
    w.findAll('nldd-button').find((b) => b.attributes('text') === text || b.attributes('accessible-label')?.startsWith(text))!;
  const change = async (selector: string, detail: object) => {
    w.find(selector).element.dispatchEvent(new CustomEvent('change', { detail }));
    await nextTick();
  };
  const pickDates = (value: string) => change('nldd-date-field', { value });
  const pickTime = (label: string, value: string) =>
    change(`nldd-form-field[label="${label}"] nldd-time-field`, { value });
  const write = async (value: string) => {
    w.find('nldd-text-field').element.dispatchEvent(new CustomEvent('input', { detail: { value } }));
    await nextTick();
  };
  const withTimes = async (checked = true) => {
    const box = w.findAll('nldd-checkbox-field').at(-1)!.element;
    box.dispatchEvent(new CustomEvent('change', { detail: { checked } }));
    await nextTick();
  };
  const withoutEnd = async (checked = true) => {
    const box = w.find('nldd-checkbox-field[label="Geen einde"]').element;
    box.dispatchEvent(new CustomEvent('change', { detail: { checked } }));
    await nextTick();
  };
  const endOn = (value: string) => change('nldd-segmented-control', { value });
  const problem = () => w.find('nldd-banner').attributes('text');
  /** The stubbed popover does not open or close by itself. */
  const popover = (event: 'open' | 'close') => w.find('nldd-popover').trigger(event);
  const pickEmoji = async (picked: { name: string; unicode: string | null }) => {
    await popover('open');
    w.findComponent({ name: 'EmojiPicker' }).vm.$emit('select', picked);
    await nextTick();
  };
  const toggleServer = async (i: number, checked: boolean) => {
    const box = w.findAll('nldd-checkbox-field')[i].element;
    // Twice, as the component does.
    box.dispatchEvent(new CustomEvent('change', { detail: { checked } }));
    box.dispatchEvent(new CustomEvent('change', { detail: { checked } }));
    await nextTick();
  };
  const save = async () => {
    await w.find('nldd-button[appearance="primary"]').trigger('click');
    await flushPromises();
  };
  return { w, button, pickDates, pickTime, write, withTimes, withoutEnd, endOn, problem, popover, pickEmoji, toggleServer, save };
}

describe('StatusDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    create.mockResolvedValue({});
    update.mockResolvedValue({});
  });
  afterEach(() => vi.useRealTimers());

  it('plans whole days on every server, the last one included', async () => {
    const { w, pickDates, pickEmoji, write, save } = mountDialog();
    await pickEmoji({ name: 'facepalm', unicode: '🤦' });
    await write('Vrij');
    await pickDates('2026-12-28/2026-12-30');
    expect(w.find('nldd-time-field').exists()).toBe(false);
    expect(w.find('nldd-button[appearance="primary"]').attributes('text')).toBe('Plannen');
    await save();
    // Mattermost's own name for it, not GitHub's.
    expect(create).toHaveBeenCalledWith({
      emoji: 'face_palm', text: 'Vrij', starts_at: midnight(28), ends_at: midnight(31), account_ids: ['a', 'b'],
    });
    expect(w.emitted('close')).toHaveLength(1);
  });

  it('starts now, without an end, unless told otherwise', async () => {
    const { w, write, save } = mountDialog(newStatusDraft(), [account('a')]);
    expect(w.find('nldd-form-field[label="Server"]').exists()).toBe(false);
    expect(w.find('nldd-date-field').exists() || w.find('nldd-time-field').exists()).toBe(false);
    await write('Vrij');
    expect(w.find('nldd-button[appearance="primary"]').attributes('text')).toBe('Instellen');
    await save();
    expect(create.mock.calls[0][0]).toMatchObject({ starts_at: null, ends_at: null, account_ids: ['a'] });
  });

  it('takes a time at either end, and drops it again', async () => {
    const { pickDates, pickTime, withTimes, write, save } = mountDialog();
    await write('Vrij');
    await pickDates('2026-12-28/2026-12-30');
    await withTimes();
    await pickTime('Begintijd', '17:00');
    await save();
    expect(create.mock.calls[0][0]).toMatchObject({
      starts_at: new Date(2026, 11, 28, 17).toISOString(), ends_at: midnight(31),
    });
    await pickTime('Eindtijd', '08:30');
    await save();
    expect(create.mock.calls[1][0].ends_at).toBe(new Date(2026, 11, 30, 8, 30).toISOString());
    await withTimes(false);
    await save();
    expect(create.mock.calls[2][0]).toMatchObject({ starts_at: midnight(28), ends_at: midnight(31) });
  });

  it('gives a text without an emoji the speech balloon, as Mattermost does', async () => {
    const { w, button, popover, pickEmoji, write, save } = mountDialog({ noEnd: true });
    const hide = vi.spyOn(w.find('nldd-popover').element as HTMLElement & { hide(): void }, 'hide');
    const label = () => w.find('nldd-icon-button').attributes('accessible-label');
    expect(label()).toBe('Emoji kiezen, nu speech balloon');
    await write('Vrij');
    await pickEmoji({ name: 'house', unicode: '🏠' });
    expect(label()).toBe('Emoji kiezen, nu house');
    await popover('open');
    await button('Standaardemoji gebruiken').trigger('click');
    expect(hide).toHaveBeenCalledTimes(2);
    await popover('close');
    expect(w.findComponent({ name: 'EmojiPicker' }).exists()).toBe(false);
    await save();
    expect(create.mock.calls[0][0].emoji).toBe('speech_balloon');
  });

  it('takes the default emoji for a status without a text', async () => {
    const { button, popover, save } = mountDialog({ id: 'p1', accountId: 'a', emoji: 'house', startsAt: midnight(28), noEnd: true });
    await popover('open');
    await button('Standaardemoji gebruiken').trigger('click');
    await save();
    expect(update.mock.calls[0][0].body).toMatchObject({ emoji: 'speech_balloon', text: '' });
  });

  it('keeps a status that is only a speech balloon', async () => {
    const { save } = mountDialog({ id: 'p1', accountId: 'a', emoji: 'speech_balloon', startsAt: midnight(28), noEnd: true });
    await save();
    expect(update.mock.calls[0][0].body).toMatchObject({ emoji: 'speech_balloon', text: '' });
  });

  it('fills in a period in one click, and keeps its end while "Geen einde" is on', async () => {
    const { w, button, write, withoutEnd, save } = mountDialog();
    const value = () => w.find('nldd-date-field').attributes('value');
    await write('Vrij');
    await button('Volgende week').trigger('click');
    expect(value()).toBe('2026-12-28/2027-01-03');
    await withoutEnd();
    expect(value()).toBe('2026-12-28');
    await save();
    expect(create.mock.calls[0][0]).toMatchObject({ starts_at: midnight(28), ends_at: null });
    await withoutEnd(false);
    expect(value()).toBe('2026-12-28/2027-01-03');
    await withoutEnd();
    await button('Morgen').trigger('click');
    expect(value()).toBe('2026-12-25/2026-12-25');
  });

  it('ends a status for now today, tomorrow, on a date or not at all', async () => {
    const { w, pickDates, pickTime, write, endOn, problem, save } = mountDialog(newStatusDraft());
    const ends = () => create.mock.calls.at(-1)![0].ends_at;
    await write('Lunch');
    await endOn('today');
    await pickTime('Eindtijd', '13:00');
    await save();
    expect(ends()).toBe(new Date(2026, 11, 24, 13).toISOString());
    await pickTime('Eindtijd', '');
    vi.setSystemTime(new Date(2026, 11, 25, 0, 1));
    await endOn('tomorrow');
    await save();
    expect(ends()).toBe(midnight(27));
    await endOn('date');
    await save();
    expect(problem()).toBe('Kies een einddatum, of kies "Geen".');
    await pickDates('2026-12-30');
    await endOn('none');
    await save();
    expect(ends()).toBeNull();
    await endOn('date');
    expect(w.find('nldd-date-field').attributes('value')).toBe('2026-12-30');
    await save();
    expect(ends()).toBe(midnight(31));
  });

  it.each([
    [null, 'Geen'],
    [midnight(25), 'Vandaag'],
    [midnight(26), 'Morgen'],
    [midnight(28), 'Datum'],
  ])('opens on the end a running status has: %s', (endsAt, label) => {
    const { w } = mountDialog({ id: 'p1', beginFixed: true, endsAt, noEnd: endsAt === null });
    const value = w.find('nldd-segmented-control').attributes('value');
    expect(w.find(`nldd-segmented-control-item[value="${value}"]`).attributes('text')).toBe(label);
  });

  it('drops an end that the begin has moved past', async () => {
    const { w, pickDates, withoutEnd } = mountDialog({ startsAt: midnight(28), endsAt: midnight(31) });
    await withoutEnd();
    await pickDates('2027-01-10');
    await withoutEnd(false);
    expect(w.find('nldd-date-field').attributes('value')).toBe('2027-01-10/');
  });

  it('moves the begin of a status without an end', async () => {
    const { w, pickDates, write, save } = mountDialog({ startsAt: midnight(28), noEnd: true });
    expect(w.find('nldd-form-field[label="Vanaf"]').exists()).toBe(true);
    await write('Weg');
    await pickDates('2026-12-30');
    await save();
    expect(create.mock.calls[0][0]).toMatchObject({ starts_at: midnight(30), ends_at: null });
  });

  it('lets go of text a field could not read, and knows what day it is', async () => {
    const { w, button } = mountDialog();
    const field = w.find('nldd-date-field').element;
    await button('Morgen').trigger('click');
    expect(w.find('nldd-date-field').element).not.toBe(field);
    vi.setSystemTime(new Date(2026, 11, 25, 0, 1));
    await button('Morgen').trigger('click');
    expect(w.find('nldd-date-field').attributes('value')).toBe('2026-12-26/2026-12-26');
  });

  it('offers today only to a status that can begin now', () => {
    expect(mountDialog().button('Vandaag')).toBeDefined();
    expect(mountDialog({ startsAt: midnight(28) }).button('Vandaag')).toBeUndefined();
  });

  it('moves only the end of a running status', async () => {
    const start = midnight(20);
    const { endOn, save } = mountDialog({ id: 'p1', beginFixed: true, accountId: 'a', emoji: 'house', startsAt: start });
    await endOn('tomorrow');
    await save();
    expect(update.mock.calls[0][0].body).toMatchObject({ starts_at: start, ends_at: midnight(26) });
  });

  it('takes one day from the calendar, and a time from an open picker', async () => {
    const { w, withTimes, write, withoutEnd, save } = mountDialog();
    await write('Vrij');
    await withTimes();
    const input = (el: Element, detail: object) => el.dispatchEvent(new CustomEvent('input', { detail }));
    input(w.find('nldd-date-field').element, { start: '2026-12-28', end: '' });
    input(w.find('nldd-date-field').element, { value: '2026-12-29/' });
    input(w.find('nldd-time-field').element, { value: '09:00' });
    await withoutEnd();
    await save();
    expect(create.mock.calls[0][0]).toMatchObject({
      starts_at: new Date(2026, 11, 29, 9).toISOString(), ends_at: null,
    });
  });

  it('leaves out a server that has to be linked again', () => {
    const { w } = mountDialog({}, [account('a'), account('b'), account('c', { status: 'expired' })]);
    expect(w.findAll('nldd-form-field[label="Server"] nldd-checkbox-field').map((b) => b.attributes('label')))
      .toEqual(['Server a', 'Server b']);
  });

  it('offers a server its own emoji only when it is the only one', async () => {
    const { w, popover, pickEmoji, toggleServer } = mountDialog();
    await popover('open');
    expect(w.findComponent({ name: 'EmojiPicker' }).props('accountId')).toBeNull();
    await popover('close');
    await toggleServer(1, false);
    await pickEmoji({ name: 'waggle_bij', unicode: null });
    expect(w.find('img').attributes('src')).toContain('waggle_bij');
    await toggleServer(1, true);
    expect(w.find('img').exists()).toBe(false);
  });

  it('leaves out a server that went while the form was open', async () => {
    const { w, write, save } = mountDialog({ beginFixed: true, noEnd: true });
    await write('Vrij');
    await w.setProps({ accounts: [account('a')] });
    await save();
    expect(create.mock.calls[0][0].account_ids).toEqual(['a']);
  });

  it('does not save on Enter while it is locked, and knows when it was started', async () => {
    const w = mount(StatusForm, { props: { draft: newStatusDraft(), accounts: [account('a')], locked: true } });
    expect(w.vm.started).toBe(false);
    const field = w.find('nldd-text-field');
    field.element.dispatchEvent(new CustomEvent('input', { detail: { value: 'Lunch' } }));
    await nextTick();
    expect(w.vm.started).toBe(true);
    await field.trigger('keydown', { key: 'Enter' });
    expect(create).not.toHaveBeenCalled();
    await w.setProps({ locked: false });
    await field.trigger('keydown', { key: 'Enter' });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('says what is missing', async () => {
    const { w, pickDates, pickTime, withTimes, write, problem, toggleServer, save } = mountDialog();
    await save();
    expect(problem()).toBe('Kies een emoji of schrijf een tekst.');
    await write('Vrij');
    await withTimes();
    await pickTime('Eindtijd', '11:00');
    await save();
    expect(problem()).toBe('Kies een einddatum, of kies "Geen einde".');
    await pickDates('2026-12-24/2026-12-24');
    await save();
    expect(problem()).toBe('Kies een einde dat na het begin en na nu ligt.');
    // The stub is a bare element, so what the field refuses is set by hand.
    for (const [i, name] of ['eindtijd', 'begintijd'].entries()) {
      const field = w.findAll('nldd-time-field')[1 - i];
      Object.assign(field.element, { validity: { valid: false } });
      await save();
      expect(problem()).toBe(`Controleer de ${name}, bijvoorbeeld 17:00.`);
      expect(field.attributes('invalid')).toBeDefined();
    }
    Object.assign(w.find('nldd-date-field').element, { validity: { valid: false } });
    await save();
    expect(problem()).toBe('Controleer de datum: dd-mm-jjjj, vanaf vandaag.');
    expect(w.find('nldd-date-field').attributes('invalid')).toBeDefined();
    await write('Weg');
    expect(w.find('nldd-banner').exists()).toBe(false);
    expect(w.find('nldd-date-field').attributes('invalid')).toBeUndefined();
    await toggleServer(0, false);
    await toggleServer(1, false);
    await save();
    expect(problem()).toBe('Kies minstens één server.');
    expect(create).not.toHaveBeenCalled();
  });

  it('changes a running status without moving its begin', async () => {
    const start = midnight(20);
    const { w, pickDates, endOn, save } = mountDialog({ id: 'p1', beginFixed: true, accountId: 'a', emoji: 'house', startsAt: start, text: 'Weg' });
    await endOn('date');
    expect(w.find('nldd-date-field').attributes('range')).toBeUndefined();
    expect(w.find('nldd-form-field[label="Server"]').exists()).toBe(false);
    await pickDates('2026-12-24');
    await save();
    expect(update).toHaveBeenCalledWith({
      id: 'p1', body: { emoji: 'house', text: 'Weg', starts_at: start, ends_at: midnight(25) },
    });
  });

  it('opens on the times of a status that has them', () => {
    const { w } = mountDialog({ startsAt: midnight(28), endsAt: new Date(2026, 11, 30, 8, 30).toISOString() });
    expect(w.find('nldd-date-field').attributes('value')).toBe('2026-12-28/2026-12-30');
    expect(w.findAll('nldd-time-field').map((f) => f.attributes('value'))).toEqual(['', '08:30']);
  });

  it('stays open with the reason when it fails', async () => {
    create.mockRejectedValue(new Error('Deze periode overlapt.'));
    const { w, write, problem, save } = mountDialog({ noEnd: true });
    await write('Vrij');
    await save();
    expect(problem()).toBe('Deze periode overlapt.');
    expect(w.emitted('close')).toBeUndefined();
  });
});
