import { computed, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';

import type { AccountStatus } from '../../types/api';
import AccountPanel from './AccountPanel.vue';

// Mock the hooks module so we control mutation outcomes without a real
// QueryClient or network layer.
vi.mock('../../api/hooks', () => ({
  useMattermostAccounts: vi.fn(),
  useCreateAccount: vi.fn(),
  useUpdateAccount: vi.fn(),
  useDeleteAccount: vi.fn(),
  useTriggerAccountSync: vi.fn(),
  useSettings: vi.fn(),
  useMarkHintSeen: vi.fn(),
}));

vi.mock('../../composables/useHint', () => ({
  useHint: vi.fn(),
}));

import * as hooks from '../../api/hooks';
import * as hintComposable from '../../composables/useHint';

function mkAccount(overrides: Partial<AccountStatus> = {}): AccountStatus {
  return {
    id: 'acc-1',
    provider: 'mattermost',
    connected: true,
    base_url: 'https://mm.example.com/api/v4',
    label: 'Werk',
    status: 'ok',
    status_detail: null,
    username: 'alice',
    last_verified_at: '2026-05-17T00:00:00Z',
    ...overrides,
  };
}

function makeMattermostAccountsMock(accounts: AccountStatus[]) {
  return {
    data: computed(() => ({ accounts })),
    isLoading: ref(false),
    mattermostAccounts: computed(() => accounts),
  };
}

function makeMutationMock(overrides: Record<string, unknown> = {}) {
  return {
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: ref(false),
    isError: ref(false),
    error: ref(null),
    ...overrides,
  };
}

describe('AccountPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hooks.useDeleteAccount).mockReturnValue(
      makeMutationMock() as ReturnType<typeof hooks.useDeleteAccount>,
    );
    vi.mocked(hooks.useUpdateAccount).mockReturnValue(
      makeMutationMock() as ReturnType<typeof hooks.useUpdateAccount>,
    );
    vi.mocked(hooks.useCreateAccount).mockReturnValue(
      makeMutationMock() as ReturnType<typeof hooks.useCreateAccount>,
    );
    vi.mocked(hooks.useTriggerAccountSync).mockReturnValue(
      makeMutationMock() as ReturnType<typeof hooks.useTriggerAccountSync>,
    );
    vi.mocked(hooks.useMattermostAccounts).mockReturnValue(
      makeMattermostAccountsMock([]) as ReturnType<typeof hooks.useMattermostAccounts>,
    );
    (hintComposable.useHint as Mock).mockReturnValue({
      active: computed(() => true),
      dismiss: vi.fn(),
    });
  });

  it('shows the create-form open by default when no servers are connected', () => {
    const wrapper = mount(AccountPanel, { props: { provider: 'mattermost' } });
    expect(wrapper.find('nldd-password-field').exists()).toBe(true);
    // No "add server" button when there are no servers yet (form already open).
    expect(
      wrapper.find('nldd-button[text="Mattermost-server toevoegen"]').exists(),
    ).toBe(false);
  });

  it('emits connected when create succeeds', async () => {
    let savedOnSuccess: (() => void) | undefined;
    vi.mocked(hooks.useCreateAccount).mockReturnValue(
      makeMutationMock({
        mutate: vi.fn((_args: unknown, options?: { onSuccess?: () => void }) => {
          savedOnSuccess = options?.onSuccess;
        }),
      }) as ReturnType<typeof hooks.useCreateAccount>,
    );

    const wrapper = mount(AccountPanel, { props: { provider: 'mattermost' } });

    const tokenField = wrapper.find('nldd-password-field');
    tokenField.element.dispatchEvent(
      new CustomEvent('input', { detail: { value: 'my-token-abc' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();

    const submitBtn = wrapper.find('nldd-button[variant="primary"]');
    await submitBtn.trigger('click');

    expect(savedOnSuccess).toBeDefined();
    savedOnSuccess!();
    await wrapper.vm.$nextTick();

    expect(wrapper.emitted('connected')).toBeTruthy();
    expect(wrapper.emitted('connected')!.length).toBe(1);
  });

  it('does not emit connected on error', async () => {
    vi.mocked(hooks.useCreateAccount).mockReturnValue(
      makeMutationMock({
        isError: ref(true),
        error: ref({ status: 422 }),
        mutate: vi.fn(), // no onSuccess call
      }) as ReturnType<typeof hooks.useCreateAccount>,
    );

    const wrapper = mount(AccountPanel, { props: { provider: 'mattermost' } });

    const tokenField = wrapper.find('nldd-password-field');
    tokenField.element.dispatchEvent(
      new CustomEvent('input', { detail: { value: 'bad-token' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();

    const submitBtn = wrapper.find('nldd-button[variant="primary"]');
    await submitBtn.trigger('click');

    expect(wrapper.emitted('connected')).toBeFalsy();
    // The message is a text attribute on nldd-banner now, not slotted content.
    expect(wrapper.find('nldd-banner[variant="critical"]').attributes('text'))
      .toContain('Token is ongeldig');
  });

  it('renders a list with one row per connected server', () => {
    vi.mocked(hooks.useMattermostAccounts).mockReturnValue(
      makeMattermostAccountsMock([
        mkAccount({ id: 'a1', label: 'Werk' }),
        mkAccount({ id: 'a2', label: 'Privé', status: 'expired' }),
      ]) as ReturnType<typeof hooks.useMattermostAccounts>,
    );

    const wrapper = mount(AccountPanel, { props: { provider: 'mattermost' } });
    const rows = wrapper.findAll('li');
    expect(rows).toHaveLength(2);
    expect(wrapper.text()).toContain('Werk');
    expect(wrapper.text()).toContain('Privé');
    // Add-form is hidden when servers exist; the add-button is shown instead.
    expect(
      wrapper.find('nldd-button[text="Mattermost-server toevoegen"]').exists(),
    ).toBe(true);
    expect(wrapper.find('nldd-password-field').exists()).toBe(false);
  });

  it('reveals the create-form on "Mattermost-server toevoegen"', async () => {
    vi.mocked(hooks.useMattermostAccounts).mockReturnValue(
      makeMattermostAccountsMock([mkAccount()]) as ReturnType<
        typeof hooks.useMattermostAccounts
      >,
    );

    const wrapper = mount(AccountPanel, { props: { provider: 'mattermost' } });
    expect(wrapper.find('nldd-password-field').exists()).toBe(false);

    await wrapper.find('nldd-button[text="Mattermost-server toevoegen"]').trigger('click');
    expect(wrapper.find('nldd-password-field').exists()).toBe(true);
  });

  it('deletes by id when disconnect is confirmed', async () => {
    const deleteMock = makeMutationMock();
    vi.mocked(hooks.useDeleteAccount).mockReturnValue(
      deleteMock as ReturnType<typeof hooks.useDeleteAccount>,
    );
    vi.mocked(hooks.useMattermostAccounts).mockReturnValue(
      makeMattermostAccountsMock([mkAccount({ id: 'acc-42' })]) as ReturnType<
        typeof hooks.useMattermostAccounts
      >,
    );

    const wrapper = mount(AccountPanel, { props: { provider: 'mattermost' } });

    // Open the disconnect dialog for this row.
    await wrapper.find('nldd-button[text="Loskoppelen"]').trigger('click');
    await wrapper.vm.$nextTick();

    // Confirm.
    await wrapper.find('nldd-button[text="Verwijder koppeling"]').trigger('click');

    expect(deleteMock.mutate).toHaveBeenCalledWith('acc-42');
  });

  it('updates by row id when "Token vervangen" form is submitted', async () => {
    const updateMock = makeMutationMock();
    vi.mocked(hooks.useUpdateAccount).mockReturnValue(
      updateMock as ReturnType<typeof hooks.useUpdateAccount>,
    );
    vi.mocked(hooks.useMattermostAccounts).mockReturnValue(
      makeMattermostAccountsMock([mkAccount({ id: 'acc-9', label: 'Werk' })]) as ReturnType<
        typeof hooks.useMattermostAccounts
      >,
    );

    const wrapper = mount(AccountPanel, { props: { provider: 'mattermost' } });

    await wrapper.find('nldd-button[text="Token vervangen"]').trigger('click');
    await wrapper.vm.$nextTick();

    const submitBtn = wrapper.find('nldd-button[variant="primary"]');
    await submitBtn.trigger('click');

    expect(updateMock.mutate).toHaveBeenCalled();
    const callArg = updateMock.mutate.mock.calls[0][0] as { id: string };
    expect(callArg.id).toBe('acc-9');
  });

  it('shows the token hint when no account is connected', () => {
    vi.mocked(hooks.useMattermostAccounts).mockReturnValue(
      makeMattermostAccountsMock([]) as ReturnType<typeof hooks.useMattermostAccounts>,
    );
    const wrapper = mount(AccountPanel, { props: { provider: 'mattermost' } });
    const hint = wrapper.findComponent({ name: 'Hint' });
    expect(hint.exists()).toBe(true);
    expect(hint.props('active')).toBe(true);
  });
});
