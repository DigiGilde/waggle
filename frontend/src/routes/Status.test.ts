import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

const { create, remove, clear, saveForm, refetch, showStatusNotification, addNotification } = vi.hoisted(() => ({
  saveForm: vi.fn(),
  refetch: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
  clear: vi.fn(),
  showStatusNotification: vi.fn(),
  addNotification: vi.fn(),
}));
const accounts = ref<unknown[]>([]);
const current = ref<{ items: unknown[] } | undefined>({ items: [] });
const planned = ref<{ items: unknown[] }>({ items: [] });
const isError = ref(false);
const started = ref(false);
const query = (data: unknown) => ({ data, isLoading: ref(false), isError, refetch });

vi.mock('../components/PageShell.vue', () => ({ default: { template: '<div><slot /></div>' } }));
vi.mock('../components/topnav/TopNav.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../components/status/StatusDialog.vue', () => ({
  default: { name: 'StatusDialog', props: ['draft', 'accounts'], emits: ['close'], template: '<div />' },
}));
vi.mock('../components/status/StatusForm.vue', () => ({
  default: {
    name: 'StatusForm', props: ['draft', 'accounts', 'locked'], emits: ['saved'], template: '<div />',
    setup: (_: unknown, { expose }: { expose(o: object): void }) => expose({ save: saveForm, busy: false, started }),
  },
}));
vi.mock('../components/notifications', () => ({ notificationBus: { add: addNotification } }));
vi.mock('../lib/statusNotification', () => ({ showStatusNotification }));
vi.mock('../api/hooks', () => ({
  useMattermostAccounts: () => ({ mattermostAccounts: accounts, isLoading: ref(false), isError: ref(false) }),
}));
vi.mock('../api/statuses', () => ({
  useCurrentStatuses: () => query(current),
  usePlannedStatuses: () => query(planned),
  useCreateStatus: () => ({ mutateAsync: create }),
  useDeleteStatus: () => ({ mutateAsync: remove, isPending: ref(false) }),
  useClearStatus: () => ({ mutateAsync: clear, isPending: ref(false) }),
}));

import Status from './Status.vue';

const account = (id: string) => ({ id, label: `Server ${id}`, connected: true, status: 'ok', provider: 'mattermost' });
const FUTURE = '2090-01-04T08:00:00Z';
const plannedRow = (over = {}) => ({
  id: 'p1', account_id: 'a', emoji: 'palm_tree', text: 'Vrij', starts_at: '2090-01-01T08:00:00Z',
  ends_at: FUTURE, state: 'scheduled', waiting_for: null, failure_detail: null, ...over,
});
const currentRow = (over = {}) => ({
  account_id: 'a', status: { emoji: 'house', text: 'Thuis', expires_at: null }, planned_status_id: null, problem: null, ...over,
});

function mountPage() {
  const w = mount(Status);
  const press = async (label: string) => {
    await w.find(`nldd-icon-button[accessible-label="${label}"]`).trigger('click');
    await flushPromises();
  };
  const dialog = () => w.findComponent({ name: 'StatusDialog' });
  return { w, press, dialog };
}

describe('Status', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    create.mockResolvedValue({});
    remove.mockResolvedValue(undefined);
    clear.mockResolvedValue(undefined);
    accounts.value = [account('a')];
    current.value = { items: [currentRow({ status: null })] };
    planned.value = { items: [] };
    isError.value = false;
    started.value = false;
  });

  it('asks to link a server first', () => {
    accounts.value = [];
    const { w } = mountPage();
    expect(w.find('nldd-inline-dialog').attributes('text')).toContain('Koppel eerst');
  });

  it('does not pass a failed load off as no status', () => {
    isError.value = true;
    current.value = undefined;
    const { w } = mountPage();
    expect(w.find('nldd-banner').attributes('variant')).toBe('critical');
    expect(w.find('nldd-list').exists()).toBe(false);
  });

  it('names the server only when there are more', () => {
    const { w } = mountPage();
    expect(w.findComponent({ name: 'StatusForm' }).exists()).toBe(true);
    expect(w.find('nldd-text-cell').exists()).toBe(false);
    accounts.value = [account('a'), account('b')];
    current.value = { items: [currentRow({ status: null }), currentRow({ account_id: 'b' })] };
    const two = mountPage();
    expect(two.w.find('nldd-text-cell').attributes('text')).toBe('Server a · Je hebt geen status ingesteld.');
  });

  it('sets a status on the page, and keeps the form until Mattermost shows it', async () => {
    const { w } = mountPage();
    const form = () => w.findComponent({ name: 'StatusForm' });
    const button = () => w.find('nldd-button[text="Status instellen"]');
    expect(form().props('draft')).toMatchObject({ beginFixed: true, startsAt: null });
    await button().trigger('click');
    expect(saveForm).toHaveBeenCalledTimes(1);
    let shown = () => {};
    refetch.mockReturnValue(new Promise<void>((resolve) => (shown = resolve)));
    const before = form().element;
    form().vm.$emit('saved');
    await flushPromises();
    expect(button().attributes('loading')).toBeDefined();
    expect(form().props('locked')).toBe(true);
    expect(form().element).toBe(before);
    shown();
    await flushPromises();
    expect(button().attributes('loading')).toBeUndefined();
    expect(form().element).not.toBe(before);
  });

  it('keeps a started form when a refresh fails or brings a status', async () => {
    const { w } = mountPage();
    const form = () => w.findComponent({ name: 'StatusForm' });
    const before = form().element;
    started.value = true;
    isError.value = true;
    current.value = { items: [currentRow({ status: null, problem: 'unreachable' })] };
    await flushPromises();
    expect(w.find('nldd-text-cell').attributes('text')).toContain('geeft geen antwoord');
    expect(form().element).toBe(before);
    started.value = false;
    await flushPromises();
    expect(form().exists()).toBe(false);
  });

  it('has no form without a server that can take a status', () => {
    accounts.value = [{ ...account('a'), status: 'expired' }];
    const { w } = mountPage();
    expect(w.findComponent({ name: 'StatusForm' }).exists()).toBe(false);
    expect(w.text()).toContain('Je hebt geen status ingesteld.');
  });

  it('plans a status from tomorrow', async () => {
    const { w, dialog } = mountPage();
    await w.find('nldd-button[text="Status plannen"]').trigger('click');
    const { beginFixed, startsAt } = dialog().props('draft');
    expect(beginFixed).toBe(false);
    expect(Date.parse(startsAt)).toBeGreaterThan(Date.now());
  });

  it('sets a status from the row of the server that has none', async () => {
    accounts.value = [account('a'), account('b'), { ...account('c'), status: 'expired' }];
    current.value = {
      items: [currentRow(), currentRow({ account_id: 'b', status: null }), currentRow({ account_id: 'c', status: null, problem: 'reconnect' })],
    };
    const { w, dialog } = mountPage();
    const buttons = w.findAll('nldd-button[text="Status instellen"]');
    expect(buttons.map((b) => b.attributes('accessible-label'))).toEqual(['Status instellen: Server b']);
    await buttons[0].trigger('click');
    expect(dialog().props('draft')).toMatchObject({ id: null, beginFixed: true, accountId: 'b', emoji: '' });
  });

  it('keeps the focus on the page when the button that set the status goes', async () => {
    const w = mount(Status, { attachTo: document.body });
    const focus = (text: string) => {
      const el = w.find(`nldd-button[text="${text}"]`).element as HTMLElement;
      el.tabIndex = 0;
      return el;
    };
    const plan = focus('Status plannen');
    focus('Status instellen').focus();
    current.value = { items: [currentRow()] };
    await flushPromises();
    expect(document.activeElement).toBe(plan);
    w.unmount();
  });

  it.each([
    ['reconnect', 'Koppel deze server opnieuw'],
    ['unreachable', 'geeft geen antwoord'],
  ])('says why a server shows nothing: %s', (problem, text) => {
    current.value = { items: [currentRow({ status: null, problem })] };
    expect(mountPage().w.find('nldd-text-cell').attributes('text')).toContain(text);
  });

  it('changes a status set outside Waggle by setting a new one', async () => {
    current.value = { items: [currentRow()] };
    const { press, dialog } = mountPage();
    await press('Wijzigen: Thuis');
    expect(dialog().props('draft')).toMatchObject({ id: null, beginFixed: true, accountId: 'a', emoji: 'house', startsAt: null });
  });

  it('changes a planned status that runs through its own row', async () => {
    current.value = { items: [currentRow({ planned_status_id: 'p1' })] };
    planned.value = { items: [plannedRow({ state: 'active', starts_at: '2020-01-01T08:00:00Z' })] };
    const { w, press, dialog } = mountPage();
    expect(w.text()).not.toContain('Vrij');
    await press('Wijzigen: Thuis');
    expect(dialog().props('draft')).toMatchObject({ id: 'p1', beginFixed: true, startsAt: '2020-01-01T08:00:00Z' });
  });

  it('keeps the tooltips shut while the dialog gives the focus back', async () => {
    current.value = { items: [currentRow()] };
    const { w, press, dialog } = mountPage();
    const timing = () => w.find('nldd-tooltip').attributes('timing');
    expect(timing()).toBe('delay');
    await press('Wijzigen: Thuis');
    expect(timing()).toBe('never');
    dialog().vm.$emit('close');
    await flushPromises();
    expect(timing()).toBe('delay');
  });

  it('clears the status, and puts it back on undo', async () => {
    current.value = { items: [currentRow()] };
    const { press } = mountPage();
    await press('Wissen: Thuis');
    expect(clear).toHaveBeenCalledWith('a');
    showStatusNotification.mock.calls[0][0].undo();
    expect(create).toHaveBeenCalledWith({
      emoji: 'house', text: 'Thuis', starts_at: null, ends_at: null, account_ids: ['a'],
    });
  });

  it('puts a status back until the planned one that follows it', async () => {
    current.value = { items: [currentRow({ status: { emoji: 'house', text: 'Thuis', expires_at: FUTURE } })] };
    planned.value = { items: [plannedRow(), plannedRow({ id: 'p2', account_id: 'b', starts_at: '2089-01-01T08:00:00Z' })] };
    const { press } = mountPage();
    await press('Wissen: Thuis');
    showStatusNotification.mock.calls[0][0].undo();
    expect(create.mock.calls[0][0]).toMatchObject({ ends_at: '2090-01-01T08:00:00Z' });
  });

  it('cancels a planned status, and plans it again on undo', async () => {
    planned.value = { items: [plannedRow()] };
    const { press } = mountPage();
    await press('Verwijderen: Vrij');
    expect(remove).toHaveBeenCalledWith('p1');
    showStatusNotification.mock.calls[0][0].undo();
    expect(create).toHaveBeenCalledWith({
      emoji: 'palm_tree', text: 'Vrij', starts_at: '2090-01-01T08:00:00Z', ends_at: FUTURE, account_ids: ['a'],
    });
  });

  it('says so when removing or putting back fails', async () => {
    planned.value = { items: [plannedRow()] };
    remove.mockRejectedValueOnce(new Error('Net aangezet.'));
    const { press } = mountPage();
    await press('Verwijderen: Vrij');
    expect(addNotification).toHaveBeenCalledWith({ message: 'Net aangezet.', variant: 'critical' });
    expect(showStatusNotification).not.toHaveBeenCalled();
    await press('Verwijderen: Vrij');
    create.mockRejectedValueOnce(new Error('Bezet.'));
    showStatusNotification.mock.calls[0][0].undo();
    await flushPromises();
    expect(addNotification).toHaveBeenLastCalledWith({ message: 'Terugzetten is mislukt. Bezet.', variant: 'critical' });
  });

  it('warns about a planned status that waits', () => {
    planned.value = { items: [plannedRow({ waiting_for: 'reconnect' })] };
    const { w } = mountPage();
    expect(w.text()).toContain('Koppel deze server opnieuw in Instellingen, anders');
    expect(w.find('nldd-tag').attributes('text')).toBe('Nog niet gezet');
  });

  it('offers a failed one again from now, without the end that passed', async () => {
    planned.value = {
      items: [plannedRow({ state: 'failed', failure_detail: 'Te laat.', starts_at: '2020-01-01T08:00:00Z', ends_at: '2020-01-02T08:00:00Z' })],
    };
    const { w, press, dialog } = mountPage();
    expect(w.text()).toContain('Te laat.');
    await press('Opnieuw instellen: Vrij');
    expect(dialog().props('draft')).toMatchObject({ id: 'p1', beginFixed: false, startsAt: null, endsAt: null, noEnd: false });
    await press('Verwijderen: Vrij');
    expect(remove).toHaveBeenCalledWith('p1');
    expect(showStatusNotification).not.toHaveBeenCalled();
  });
});
