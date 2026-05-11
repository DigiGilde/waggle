import { ref } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import AccountPanel from './AccountPanel.vue';

// Mock the hooks module so we control mutation outcomes without a real
// QueryClient or network layer.
vi.mock('../../api/hooks', () => ({
  usePutAccount: vi.fn(),
  useDeleteAccount: vi.fn(),
}));

import * as hooks from '../../api/hooks';

function makeDeleteMock() {
  return {
    mutate: vi.fn(),
    isPending: ref(false),
    isError: ref(false),
    error: ref(null),
  };
}

function makePutMock(overrides = {}) {
  return {
    mutate: vi.fn(),
    isPending: ref(false),
    isError: ref(false),
    error: ref(null),
    ...overrides,
  };
}

describe('AccountPanel', () => {
  beforeEach(() => {
    vi.mocked(hooks.useDeleteAccount).mockReturnValue(makeDeleteMock() as ReturnType<typeof hooks.useDeleteAccount>);
  });

  it('emits connected when PUT succeeds', async () => {
    let savedOnSuccess: (() => void) | undefined;

    vi.mocked(hooks.usePutAccount).mockReturnValue({
      ...makePutMock({
        mutate: vi.fn((_args: unknown, options?: { onSuccess?: () => void }) => {
          savedOnSuccess = options?.onSuccess;
        }),
      }),
    } as ReturnType<typeof hooks.usePutAccount>);

    const wrapper = mount(AccountPanel, {
      props: { provider: 'mattermost', account: undefined },
    });

    // Fill token field so the submit is not blocked.
    const tokenField = wrapper.find('nldd-password-field');
    tokenField.element.dispatchEvent(
      new CustomEvent('input', { detail: { value: 'my-token-abc' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();

    // Submit the form.
    const submitBtn = wrapper.find('nldd-button[variant="primary"]');
    await submitBtn.trigger('click');

    // onSuccess callback should have been registered.
    expect(savedOnSuccess).toBeDefined();

    // Simulate success.
    savedOnSuccess!();
    await wrapper.vm.$nextTick();

    expect(wrapper.emitted('connected')).toBeTruthy();
    expect(wrapper.emitted('connected')!.length).toBe(1);
  });

  it('does not emit connected on error', async () => {
    vi.mocked(hooks.usePutAccount).mockReturnValue({
      ...makePutMock({
        isError: ref(true),
        error: ref({ status: 422 }),
        mutate: vi.fn(), // no onSuccess call
      }),
    } as ReturnType<typeof hooks.usePutAccount>);

    const wrapper = mount(AccountPanel, {
      props: { provider: 'mattermost', account: undefined },
    });

    const tokenField = wrapper.find('nldd-password-field');
    tokenField.element.dispatchEvent(
      new CustomEvent('input', { detail: { value: 'bad-token' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();

    const submitBtn = wrapper.find('nldd-button[variant="primary"]');
    await submitBtn.trigger('click');

    expect(wrapper.emitted('connected')).toBeFalsy();
  });
});
