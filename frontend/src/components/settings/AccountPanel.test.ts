import { computed, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';

import type { AccountStatusResponse } from '../../types/api';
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

function mkAccount(overrides: Partial<AccountStatusResponse> = {}): AccountStatusResponse {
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

function makeMattermostAccountsMock(accounts: AccountStatusResponse[]) {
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

  it('submits the entered token via createAccount', async () => {
    const mutate = vi.fn();
    vi.mocked(hooks.useCreateAccount).mockReturnValue(
      makeMutationMock({ mutate }) as ReturnType<typeof hooks.useCreateAccount>,
    );

    const wrapper = mount(AccountPanel, { props: { provider: 'mattermost' } });

    const tokenField = wrapper.find('nldd-password-field');
    tokenField.element.dispatchEvent(
      new CustomEvent('input', { detail: { value: 'my-token-abc' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();

    const submitBtn = wrapper.find('nldd-button[appearance="primary"]');
    await submitBtn.trigger('click');

    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'my-token-abc' }),
      expect.anything(),
    );
  });

  function mountWithCreateError(error: unknown) {
    vi.mocked(hooks.useCreateAccount).mockReturnValue(
      makeMutationMock({
        isError: ref(true),
        error: ref(error),
        mutate: vi.fn(), // no onSuccess call
      }) as ReturnType<typeof hooks.useCreateAccount>,
    );
    return mount(AccountPanel, { props: { provider: 'mattermost' } });
  }

  it('puts an invalid token on the token field, not in the banner', () => {
    const wrapper = mountWithCreateError({ status: 422 });

    const tokenField = wrapper.find('nldd-password-field');
    expect(tokenField.attributes('invalid')).toBeDefined();
    expect(wrapper.find('#new-token-error').text()).toContain('Token is ongeldig');
    expect(wrapper.find('nldd-banner[variant="critical"]').exists()).toBe(false);
  });

  it('puts a rejected base-URL on the base-URL field rather than on the token', () => {
    const wrapper = mountWithCreateError({
      status: 422,
      body: { detail: [{ loc: ['body', 'base_url'], msg: 'nope' }] },
    });

    expect(wrapper.find('nldd-password-field').attributes('invalid')).toBeUndefined();
    expect(wrapper.find('#new-baseurl-error').text()).toContain('basis-URL');
  });

  it('puts an unreachable server on the base-URL field', () => {
    const wrapper = mountWithCreateError({ status: 502 });
    expect(wrapper.find('#new-baseurl-error').text()).toContain('niet bereiken');
  });

  // The regression this guards: an error with no status used to render nothing.
  it('still shows an error that carries no status, panel-level', () => {
    const wrapper = mountWithCreateError(new TypeError('Failed to fetch'));

    expect(wrapper.find('nldd-banner[variant="critical"]').attributes('text'))
      .toContain('Opslaan mislukt');
    expect(wrapper.find('nldd-password-field').attributes('invalid')).toBeUndefined();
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

  it.each([
    ['expired', null, 'Token verlopen - vervang het token om weer te synchroniseren.'],
    ['error', 'certificaat ongeldig', 'certificaat ongeldig'],
  ] as const)('warns in a banner about a server that is %s', (status, status_detail, text) => {
    vi.mocked(hooks.useMattermostAccounts).mockReturnValue(
      makeMattermostAccountsMock([mkAccount({ status, status_detail })]) as ReturnType<
        typeof hooks.useMattermostAccounts
      >,
    );

    const wrapper = mount(AccountPanel, { props: { provider: 'mattermost' } });
    expect(wrapper.find('nldd-banner[variant="warning"]').attributes('text')).toBe(text);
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
    // The way out sits in the form's title bar, away from the submit button.
    const stop = wrapper.find('nldd-title[text="Mattermost-server toevoegen"] nldd-button[slot="end"]');
    expect(stop.attributes('text')).toBe('Niet toevoegen');
    await stop.trigger('click');
    expect(wrapper.find('nldd-password-field').exists()).toBe(false);
  });

  it('closes the "Token vervangen" form from its title bar', async () => {
    vi.mocked(hooks.useMattermostAccounts).mockReturnValue(
      makeMattermostAccountsMock([mkAccount()]) as ReturnType<
        typeof hooks.useMattermostAccounts
      >,
    );

    const wrapper = mount(AccountPanel, { props: { provider: 'mattermost' } });
    await wrapper.find('nldd-button[text="Token vervangen"]').trigger('click');
    expect(wrapper.find('nldd-password-field').exists()).toBe(true);
    expect(wrapper.findAll('form nldd-button-group nldd-button').map((b) => b.attributes('text')))
      .toEqual(['Opslaan en testen']);

    await wrapper.find('nldd-title[text="Token vervangen"] nldd-button[slot="end"]').trigger('click');
    expect(wrapper.find('nldd-password-field').exists()).toBe(false);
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

    const submitBtn = wrapper.find('nldd-button[appearance="primary"]');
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
