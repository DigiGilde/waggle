import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

import type { AccountTarget, AllTargetsState } from '../../api/mmCompose';
import { EMPTY_FILTERS, MAX_FILTER_PICKS, type SearchFilters as Filters } from '../../lib/searchFilters';
import { isOverlayOpen } from '../../stores/overlayHost';

const { useAllTargets } = vi.hoisted(() => ({ useAllTargets: vi.fn() }));

vi.mock('../../api/mmCompose', async () => {
  const actual = await vi.importActual<typeof import('../../api/mmCompose')>('../../api/mmCompose');
  return { ...actual, useAllTargets };
});
vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return { ...actual, api: { get: vi.fn(), post: vi.fn() } };
});

import { ApiError, api } from '../../api/client';
import SearchFilters from './SearchFilters.vue';

const ONE = [{ id: 'a1', label: 'Rijksoverheid' }];
const TWO = [...ONE, { id: 'a2', label: 'Gemeente' }];

function target(channelId: string, overrides: Partial<AccountTarget> = {}): AccountTarget {
  return {
    kind: 'channel',
    channel_id: channelId,
    channel_type: 'O',
    display_name: channelId,
    team_id: 't1',
    team_display_name: 'Digitale Overheid',
    avatar_version: 0,
    last_post_at: 0,
    last_viewed_at: 0,
    muted: false,
    accountId: 'a1',
    accountLabel: 'Rijksoverheid',
    ...overrides,
  };
}

function dm(userId: string, name: string, overrides: Partial<AccountTarget> = {}): AccountTarget {
  return target(`dm-${userId}`, {
    kind: 'conversation',
    channel_type: 'D',
    display_name: name,
    username: userId,
    mm_user_id: userId,
    team_id: null,
    team_display_name: null,
    ...overrides,
  });
}

const NOOR = dm('noor', 'Noor Bakker');
const GROUP = target('gm', {
  kind: 'conversation',
  channel_type: 'G',
  display_name: 'Noor, Sam',
  team_display_name: null,
});

type Sheet = ReturnType<typeof mountSheet>;
let mounted: Sheet | null = null;

function mountSheet(
  state: Partial<AllTargetsState> = {},
  filters: Partial<Filters> = {},
  open = true,
) {
  useAllTargets.mockReturnValue(
    ref({
      items: [],
      accounts: ONE,
      hasNoAccount: false,
      isLoading: false,
      isPartial: false,
      pendingAccountIds: [],
      isAllFailed: false,
      accountErrors: [],
      refetch: vi.fn(),
      ...state,
    }),
  );
  mounted = mount(SearchFilters, {
    props: { open, filters: { ...EMPTY_FILTERS, ...filters } },
    global: { plugins: [[VueQueryPlugin, { queryClient: new QueryClient() }]] },
  });
  return mounted;
}

const $ = (selector: string) => document.body.querySelector<HTMLElement>(selector)!;
const sheetEl = () => $('nldd-sheet');
const fieldOf = (label: string) => $(`nldd-form-field[label="${label}"]`);
const tokenField = (label: string) => fieldOf(label).querySelector<HTMLElement>('nldd-token-field')!;
const switchField = (label: string) => $(`nldd-switch-field[label="${label}"]`);
const dateField = () => $('nldd-date-field');
const periodList = () => fieldOf('Periode').querySelector('select')!;

/** The options offered: not the disabled empty row, not the picked ones. */
function options(label: string) {
  const picked = (tokenField(label).getAttribute('values') ?? '').split(',');
  return [...tokenField(label).querySelectorAll('nldd-menu-item:not([disabled])')].filter(
    (i) => !picked.includes(i.getAttribute('value')!),
  );
}
const optionTexts = (label: string) => options(label).map((i) => i.getAttribute('text'));
const emptyRow = (label: string) =>
  tokenField(label).querySelector('nldd-menu-item[disabled]')?.getAttribute('text');

// Dispatched on the host itself: it carries the listener.
async function send(el: HTMLElement, type: string, detail?: unknown) {
  el.dispatchEvent(new CustomEvent(type, { detail }));
  await flushPromises();
}
const type = (label: string, value: string) => send(tokenField(label), 'input', { value });
const pick = (label: string, values: string[]) => send(tokenField(label), 'change', { values });
async function press(text: string) {
  $(`nldd-button[text="${text}"]`).dispatchEvent(new MouseEvent('click'));
  await nextTick();
}
const applied = (sheet: Sheet) => sheet.emitted('update:filters')?.map(([f]) => f);
async function choosePeriod(value: string) {
  periodList().value = value;
  periodList().dispatchEvent(new Event('change'));
  await flushPromises();
}

beforeEach(() => {
  (api.post as Mock).mockReset().mockResolvedValue({ items: [] });
});

afterEach(() => {
  mounted?.unmount();
  mounted = null;
  vi.useRealTimers();
});

describe('the sheet', () => {
  it('stays mounted under body and only opens on demand', async () => {
    const sheet = mountSheet({}, {}, false);
    expect(sheetEl().parentElement).toBe(document.body);
    expect(sheetEl().hasAttribute('open')).toBe(false);
    expect(isOverlayOpen()).toBe(false);

    const el = sheetEl();
    await sheet.setProps({ open: true });
    expect(sheetEl()).toBe(el);
    expect(el.hasAttribute('open')).toBe(true);
    expect(isOverlayOpen()).toBe(true);
    expect(document.body.style.overflow).toBe('hidden');

    await sheet.setProps({ open: false });
    expect(isOverlayOpen()).toBe(false);
    expect(document.body.style.overflow).toBe('');
  });

  it('gives the shortcuts back when the page goes away while it is open', () => {
    mountSheet().unmount();
    mounted = null;
    expect(isOverlayOpen()).toBe(false);
  });

  it('drops the copy when it closes without applying', async () => {
    const sheet = mountSheet();
    await send(switchField('Alleen mijn berichten'), 'change', { checked: true });
    await send(sheetEl(), 'close');
    expect(sheet.emitted('close')).toHaveLength(1);
    expect(applied(sheet)).toBeUndefined();

    await sheet.setProps({ open: false });
    await sheet.setProps({ open: true });
    expect(switchField('Alleen mijn berichten').hasAttribute('checked')).toBe(false);
  });

  it('does not close on the close event of something inside it', async () => {
    const sheet = mountSheet({}, { dateFrom: '2026-01-01' });
    dateField().dispatchEvent(new CustomEvent('close', { bubbles: true }));
    await nextTick();
    expect(sheet.emitted('close')).toBeUndefined();
  });

  it('applies once, and leaves the filters it was given alone', async () => {
    const sheet = mountSheet({ items: [NOOR] });
    await send(switchField('Ook in gearchiveerde kanalen'), 'change', { checked: false });
    await pick('Van', ['a1:noor']);
    await press('Toepassen');
    expect(applied(sheet)).toEqual([
      {
        ...EMPTY_FILTERS,
        includeArchived: false,
        people: [{ accountId: 'a1', userId: 'noor', label: 'Noor Bakker' }],
      },
    ]);
    expect(EMPTY_FILTERS.people).toEqual([]);

    // The sheet's own close event follows once the parent has closed it.
    await sheet.setProps({ open: false });
    await send(sheetEl(), 'close');
    expect(sheet.emitted('close')).toHaveLength(1);
  });

  // Mattermost reads several senders as any of them, so both would widen the search.
  it('empties "Van" when "Alleen mijn berichten" goes on', async () => {
    const sheet = mountSheet({ items: [NOOR] });
    await pick('Van', ['a1:noor']);
    await send(switchField('Alleen mijn berichten'), 'change', { checked: true });
    expect(tokenField('Van').getAttribute('values')).toBe('');
    await press('Toepassen');
    expect(applied(sheet)).toEqual([{ ...EMPTY_FILTERS, onlyMine: true }]);
  });

  it('switches "Alleen mijn berichten" off when a person is picked, not for a channel', async () => {
    const sheet = mountSheet({ items: [NOOR] });
    await send(switchField('Alleen mijn berichten'), 'change', { checked: true });
    await pick('In', ['a1:dm-noor']);
    expect(switchField('Alleen mijn berichten').hasAttribute('checked')).toBe(true);
    await pick('Van', ['a1:noor']);
    expect(switchField('Alleen mijn berichten').hasAttribute('checked')).toBe(false);
    await press('Toepassen');
    expect(applied(sheet)).toEqual([
      {
        ...EMPTY_FILTERS,
        people: [{ accountId: 'a1', userId: 'noor', label: 'Noor Bakker' }],
        channels: [{ accountId: 'a1', channelId: 'dm-noor', label: 'Noor Bakker' }],
      },
    ]);
  });

  it('keeps the picked people when "Alleen mijn berichten" goes off', async () => {
    const people = [{ accountId: 'a1', userId: 'noor', label: 'Noor Bakker' }];
    const sheet = mountSheet({ items: [NOOR] }, { people });
    await send(switchField('Alleen mijn berichten'), 'change', { checked: false });
    await press('Toepassen');
    expect(applied(sheet)).toEqual([{ ...EMPTY_FILTERS, people }]);
  });

  it('takes "Zoek precies wat ik typ" along, off by default and explained', async () => {
    const sheet = mountSheet();
    const exact = switchField('Zoek precies wat ik typ');
    expect(exact.hasAttribute('checked')).toBe(false);
    expect(exact.closest('nldd-form-field')?.getAttribute('help-text')).toBe(
      'Zonder andere woordvormen, zoals meervoud en vervoegingen.',
    );
    await send(exact, 'change', { checked: true });
    expect(exact.hasAttribute('checked')).toBe(true);
    await press('Toepassen');
    expect(applied(sheet)).toEqual([{ ...EMPTY_FILTERS, exactWords: true }]);
  });

  it('"Wis filters" empties the copy only', async () => {
    const sheet = mountSheet(
      { items: [NOOR] },
      {
        onlyMine: true,
        includeArchived: false,
        exactWords: true,
        dateFrom: '2026-01-01',
        people: [{ accountId: 'a1', userId: 'noor', label: 'Noor Bakker' }],
      },
    );
    await press('Wis filters');
    expect(applied(sheet)).toBeUndefined();
    expect(tokenField('Van').getAttribute('values')).toBe('');
    expect(periodList().value).toBe('');
    expect(dateField()).toBeNull();
    expect(switchField('Zoek precies wat ik typ').hasAttribute('checked')).toBe(false);
    await press('Toepassen');
    expect(applied(sheet)).toEqual([EMPTY_FILTERS]);
  });
});

describe('people', () => {
  it('offers direct conversations, not groups or channels', () => {
    mountSheet({ items: [NOOR, GROUP, target('Algemeen')] });
    expect(optionTexts('Van')).toEqual(['Noor Bakker']);
    expect(options('Van')[0].getAttribute('details')).toBe('@noor');
  });

  it('ignores the native input event, which has no value', async () => {
    mountSheet({ items: [NOOR, dm('sam', 'Sam')] });
    await type('Van', 'sam');
    tokenField('Van').dispatchEvent(new Event('input'));
    await nextTick();
    expect(optionTexts('Van')).toEqual(['Sam']);
  });

  it('asks the servers once the typing stops, and adds new people at the end', async () => {
    vi.useFakeTimers();
    mountSheet({ items: [NOOR], accounts: TWO });
    (api.post as Mock).mockImplementation((_url, body: { account_id: string }) =>
      Promise.resolve({
        items:
          body.account_id === 'a1'
            ? [
                { display_name: 'Noor Bakker', username: 'noor', mm_user_id: 'noor' },
                { display_name: 'Aart Noordam', username: 'aart', mm_user_id: 'aart' },
              ]
            : [{ display_name: 'Noor Bakker', username: 'noor', mm_user_id: 'noor' }],
      }),
    );
    await type('Van', 'no');
    await type('Van', 'noo');
    await type('Van', 'noor');
    expect(api.post).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();

    expect((api.post as Mock).mock.calls.map(([, body]) => body.q)).toEqual(['noor', 'noor']);
    expect(options('Van').map((o) => [o.getAttribute('text'), o.getAttribute('details')])).toEqual([
      ['Noor Bakker', '@noor, Rijksoverheid'],
      ['Aart Noordam', '@aart, Rijksoverheid'],
      ['Noor Bakker', '@noor, Gemeente'],
    ]);
  });

  // With no option in its menu the token field removes the input being typed in.
  it.each(['', '   ', 'n', 'xyz', 'één 🙂', '"\'', 'x'.repeat(500)])(
    'always leaves a row while typing %j',
    async (typed) => {
      vi.useFakeTimers();
      mountSheet();
      await type('Van', typed);
      expect(emptyRow('Van')).toBeTruthy();
      await vi.advanceTimersByTimeAsync(300);
      await flushPromises();
      expect(emptyRow('Van')).toBe(
        typed === 'xyz' || typed.startsWith('één') || typed.length > 9
          ? 'Geen personen gevonden'
          : 'Typ een naam',
      );
    },
  );

  // NLDD moves the highlight back to the first option whenever `values` is
  // assigned, an equal array included. The stub has no such property, so give
  // it one: Vue then assigns to it as it does to the real element.
  it('assigns the picked values again only after a pick, not while suggestions change', async () => {
    vi.useFakeTimers();
    mountSheet({ items: [NOOR] });
    const assigned = vi.fn();
    for (const label of ['Van', 'In']) {
      Object.defineProperty(tokenField(label), 'values', {
        get: () => [],
        set: (values: string[]) => assigned(label, values),
      });
    }
    (api.post as Mock).mockResolvedValue({
      items: [{ display_name: 'Aart Noordam', username: 'aart', mm_user_id: 'aart' }],
    });
    await type('Van', 'noor');
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    expect(optionTexts('Van')).toEqual(['Noor Bakker', 'Aart Noordam']);
    const state = useAllTargets.mock.results.at(-1)!.value;
    state.value = { ...state.value, items: [NOOR, GROUP] };
    await flushPromises();
    expect(optionTexts('In')).toEqual(['Noor Bakker', 'Noor, Sam']);
    expect(assigned).not.toHaveBeenCalled();

    await pick('Van', ['a1:noor']);
    expect(assigned).toHaveBeenCalledWith('Van', ['a1:noor']);
  });

  // The token field seats its highlight when `values` is assigned, not when
  // options are added. Without one, Enter picks nothing.
  it('assigns the values again when the first options arrive after the typing', async () => {
    vi.useFakeTimers();
    mountSheet();
    const assigned = vi.fn();
    for (const label of ['Van', 'In']) {
      Object.defineProperty(tokenField(label), 'values', {
        get: () => [],
        set: (values: string[]) => assigned(label, values),
      });
    }
    (api.post as Mock).mockResolvedValue({
      items: [{ display_name: 'Aart Noordam', username: 'aart', mm_user_id: 'aart' }],
    });
    await type('Van', 'aart');
    expect(optionTexts('Van')).toEqual([]);
    expect(assigned).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    expect(optionTexts('Van')).toEqual(['Aart Noordam']);
    expect(assigned.mock.calls).toEqual([['Van', []]]);

    // And when the last option goes: the field then shows its empty row.
    await type('Van', 'zzz');
    expect(optionTexts('Van')).toEqual([]);
    expect(assigned.mock.calls).toEqual([['Van', []], ['Van', []]]);
  });

  it('drops the people found for the previous text as soon as the text changes', async () => {
    vi.useFakeTimers();
    mountSheet();
    (api.post as Mock).mockResolvedValue({
      items: [{ display_name: 'Aart Noordam', username: 'aart', mm_user_id: 'aart' }],
    });
    await type('Van', 'no');
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    expect(optionTexts('Van')).toEqual(['Aart Noordam']);

    await type('Van', 'sam');
    expect(optionTexts('Van')).toEqual([]);
    expect(emptyRow('Van')).toBe('Zoeken...');
  });

  it('says that a server could not be asked', async () => {
    vi.useFakeTimers();
    (api.post as Mock).mockRejectedValue(new ApiError(401, null, 'x'));
    mountSheet();
    await type('Van', 'noor');
    expect(emptyRow('Van')).toBe('Zoeken...');
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    expect(fieldOf('Van').getAttribute('help-text')).toBe(
      'De lijst is niet compleet: laden van Rijksoverheid is mislukt.',
    );
    expect(fieldOf('In').hasAttribute('help-text')).toBe(false);
  });

  it('keeps the name of a picked person who is no longer a suggestion', async () => {
    mountSheet({ items: [NOOR, dm('sam', 'Sam')] });
    await pick('Van', ['a1:noor']);
    await type('Van', 'sam');
    expect(optionTexts('Van')).toEqual(['Sam']);
    expect(
      tokenField('Van').querySelector('nldd-menu-item[value="a1:noor"]')?.getAttribute('text'),
    ).toBe('Noor Bakker');
  });

  it('shows every suggestion again after a pick, and keeps typed text on a removal', async () => {
    mountSheet({ items: [NOOR, dm('sam', 'Sam'), dm('kim', 'Kim')] });
    await type('Van', 'sam');
    await pick('Van', ['a1:sam']);
    expect(optionTexts('Van')).toEqual(['Noor Bakker', 'Kim']);
    await type('Van', 'kim');
    await pick('Van', []);
    expect(optionTexts('Van')).toEqual(['Kim']);
  });

  it('stops offering at the limit and says why', async () => {
    const all = Array.from({ length: MAX_FILTER_PICKS + 2 }, (_, i) => dm(`u${i}`, `Persoon ${i}`));
    const sheet = mountSheet({ items: all });
    const values = all.map((t) => `a1:${t.mm_user_id}`);
    await pick('Van', values.slice(0, MAX_FILTER_PICKS - 1));
    expect(fieldOf('Van').hasAttribute('help-text')).toBe(false);

    const focus = vi.spyOn(tokenField('Van'), 'focus');
    await pick('Van', values.slice(0, MAX_FILTER_PICKS));
    expect(focus).toHaveBeenCalledOnce();
    expect(options('Van')).toEqual([]);
    expect(emptyRow('Van')).toBeUndefined();
    expect(fieldOf('Van').getAttribute('help-text')).toContain('maximaal 5 personen');

    await pick('Van', values);
    await press('Toepassen');
    expect((applied(sheet)![0] as Filters).people).toHaveLength(MAX_FILTER_PICKS);
  });
});

describe('channels', () => {
  it('matches on every word and says where each one is', async () => {
    mountSheet({
      accounts: TWO,
      items: [
        target('c1', { display_name: 'Off-topic' }),
        target('c1', { display_name: 'Off-topic', accountId: 'a2', accountLabel: 'Gemeente', team_display_name: 'Beheer' }),
        GROUP,
        NOOR,
      ],
    });
    expect(options('In').map((o) => o.getAttribute('details'))).toEqual([
      'Digitale Overheid, Rijksoverheid',
      'Beheer, Gemeente',
      'Groepsgesprek, Rijksoverheid',
      '@noor, Rijksoverheid',
    ]);
    await type('In', '  BEHEER off ');
    expect(options('In').map((o) => o.getAttribute('value'))).toEqual(['a2:c1']);
    await type('In', 'bestaat niet');
    expect(emptyRow('In')).toBe('Geen kanalen of gesprekken gevonden');
    expect(api.post).not.toHaveBeenCalled();
  });

  it.each(['@noor', '@Noor bakker', 'bakker @noor'])(
    'finds a conversation by the name its option shows: %j',
    async (typed) => {
      mountSheet({ items: [NOOR, target('Algemeen')] });
      await type('In', typed);
      expect(optionTexts('In')).toEqual(['Noor Bakker']);
      await type('Van', typed);
      expect(optionTexts('Van')).toEqual(['Noor Bakker']);
    },
  );

  it('still offers everything for a lone "@", and leaves one inside a word alone', async () => {
    mountSheet({ items: [NOOR, target('c1', { display_name: 'info@noor' })] });
    await type('In', '@');
    expect(optionTexts('In')).toEqual(['Noor Bakker', 'info@noor']);
    await type('In', 'info@noor');
    expect(optionTexts('In')).toEqual(['info@noor']);
  });

  it('keeps the same channel id on two servers apart', async () => {
    const sheet = mountSheet({
      accounts: TWO,
      items: [target('c1'), target('c1', { accountId: 'a2', accountLabel: 'Gemeente' })],
    });
    await pick('In', ['a2:c1']);
    await press('Toepassen');
    expect((applied(sheet)![0] as Filters).channels).toEqual([
      { accountId: 'a2', channelId: 'c1', label: 'c1' },
    ]);
  });

  it('names a server whose channels did not load', () => {
    mountSheet({
      accounts: TWO,
      items: [NOOR],
      accountErrors: [{ accountId: 'a2', label: 'Gemeente', error: new Error('x') }],
    });
    expect(fieldOf('In').getAttribute('help-text')).toContain('Gemeente');
  });

  it('shows no more than twenty at once', () => {
    mountSheet({ items: Array.from({ length: 300 }, (_, i) => target(`c${i}`)) });
    expect(options('In')).toHaveLength(20);
  });
});

describe('period', () => {
  it('offers every day, the named periods, one day and a period of your own', () => {
    mountSheet();
    expect([...periodList().options].map((o) => [o.value, o.text.trim()])).toEqual([
      ['', 'Altijd'],
      ['this-month', 'Deze maand'],
      ['last-month', 'Vorige maand'],
      ['last-30-days', 'Afgelopen 30 dagen'],
      ['last-6-months', 'Afgelopen 6 maanden'],
      ['last-12-months', 'Afgelopen 12 maanden'],
      ['day', 'Eén dag'],
      ['custom', 'Eigen periode'],
    ]);
    expect(periodList().value).toBe('');
    expect(dateField()).toBeNull();
  });

  it('applies a named period by its name, without days and without a date field', async () => {
    const sheet = mountSheet();
    await choosePeriod('last-month');
    expect(dateField()).toBeNull();
    await press('Toepassen');
    expect(applied(sheet)).toEqual([{ ...EMPTY_FILTERS, period: 'last-month' }]);
  });

  it('shows the named period it was given', () => {
    mountSheet({}, { period: 'last-30-days' });
    expect(periodList().value).toBe('last-30-days');
  });

  it('drops the days typed before a named period is chosen', async () => {
    const sheet = mountSheet({}, { dateFrom: '2026-01-01', dateTo: '2026-01-31' });
    await choosePeriod('this-month');
    await press('Toepassen');
    expect(applied(sheet)).toEqual([{ ...EMPTY_FILTERS, period: 'this-month' }]);
  });

  it('goes back to every day', async () => {
    const sheet = mountSheet({}, { period: 'last-month' });
    await choosePeriod('');
    await press('Toepassen');
    expect(applied(sheet)).toEqual([EMPTY_FILTERS]);
  });

  describe('one day', () => {
    it('takes a single day for both ends', async () => {
      const sheet = mountSheet();
      await choosePeriod('day');
      expect(fieldOf('Dag')).not.toBeNull();
      expect(dateField().hasAttribute('range')).toBe(false);
      expect(dateField().getAttribute('max')).toBe('today');
      await send(dateField(), 'change', { value: '2026-12-15' });
      await press('Toepassen');
      expect(applied(sheet)).toEqual([
        { ...EMPTY_FILTERS, dateFrom: '2026-12-15', dateTo: '2026-12-15' },
      ]);
    });

    it('is what filters with the same first and last day show', () => {
      mountSheet({}, { dateFrom: '2026-12-15', dateTo: '2026-12-15' });
      expect(periodList().value).toBe('day');
      expect(dateField().getAttribute('value')).toBe('2026-12-15');
    });

    it('starts from the first day of a period of your own', async () => {
      const sheet = mountSheet({}, { dateFrom: '2026-01-01', dateTo: '2026-01-31' });
      await choosePeriod('day');
      expect(dateField().getAttribute('value')).toBe('2026-01-01');
      await press('Toepassen');
      expect(applied(sheet)).toEqual([
        { ...EMPTY_FILTERS, dateFrom: '2026-01-01', dateTo: '2026-01-01' },
      ]);
    });

    it('applies as every day when the day is emptied', async () => {
      const sheet = mountSheet({}, { dateFrom: '2026-12-15', dateTo: '2026-12-15' });
      await send(dateField(), 'change', { value: '' });
      await press('Toepassen');
      expect(applied(sheet)).toEqual([EMPTY_FILTERS]);
    });
  });

  describe('a period of your own', () => {
    it.each([
      ['2026-01-01/2026-01-31', '2026-01-01', '2026-01-31'],
      ['2026-02-01/2026-01-31', '2026-01-31', '2026-02-01'],
      ['2026-01-01/', '2026-01-01', null],
      ['/2026-01-31', null, '2026-01-31'],
      ['', null, null],
    ])('%j', async (value, dateFrom, dateTo) => {
      const sheet = mountSheet();
      await choosePeriod('custom');
      expect(fieldOf('Eerste en laatste dag')).not.toBeNull();
      expect(dateField().hasAttribute('range')).toBe(true);
      await send(dateField(), 'change', { value });
      await press('Toepassen');
      expect(applied(sheet)).toEqual([{ ...EMPTY_FILTERS, dateFrom, dateTo }]);
    });

    it('takes no day after today and shows the period it was given', () => {
      mountSheet({}, { dateTo: '2026-01-31' });
      expect(periodList().value).toBe('custom');
      expect(dateField().getAttribute('max')).toBe('today');
      expect(dateField().getAttribute('value')).toBe('/2026-01-31');
    });

    it('keeps the days of one day', async () => {
      mountSheet({}, { dateFrom: '2026-12-15', dateTo: '2026-12-15' });
      await choosePeriod('custom');
      expect(dateField().getAttribute('value')).toBe('2026-12-15/2026-12-15');
    });
  });

  it('does not apply over a date that is no date', async () => {
    const sheet = mountSheet();
    await choosePeriod('custom');
    const field = dateField() as HTMLElement & { validity?: unknown; validationMessage?: string };
    field.validity = { valid: false };
    field.validationMessage = 'Geen geldige datum.';
    const focus = vi.spyOn(field, 'focus');
    await press('Toepassen');
    expect(applied(sheet)).toBeUndefined();
    expect(sheet.emitted('close')).toBeUndefined();
    expect(focus).toHaveBeenCalled();
    expect(field.hasAttribute('invalid')).toBe(true);
    expect($('nldd-validation-item').textContent).toContain('Geen geldige datum.');
  });

  it('leaves a date that is no date behind with its field', async () => {
    const sheet = mountSheet();
    await choosePeriod('custom');
    const field = dateField() as HTMLElement & { validity?: unknown };
    field.validity = { valid: false };
    await press('Toepassen');
    expect(applied(sheet)).toBeUndefined();

    await choosePeriod('last-month');
    await press('Toepassen');
    expect(applied(sheet)).toEqual([{ ...EMPTY_FILTERS, period: 'last-month' }]);
  });
});
