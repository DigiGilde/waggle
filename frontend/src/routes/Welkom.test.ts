import { ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Welkom from './Welkom.vue';

// Mock vue-router so we can assert on router.replace calls.
const mockReplace = vi.fn();
const { logoutMutate } = vi.hoisted(() => ({ logoutMutate: vi.fn() }));
vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: mockReplace }),
}));

vi.mock('../api/hooks', () => ({
  useAcceptTerms: vi.fn(),
  useLogout: () => ({ mutate: logoutMutate }),
}));

import * as hooks from '../api/hooks';

function makeAcceptTermsMock(overrides = {}) {
  return {
    mutateAsync: vi.fn().mockResolvedValue({ authenticated: true, terms_accepted: true }),
    isPending: ref(false),
    isError: ref(false),
    ...overrides,
  };
}

function mountWelkom(acceptMock = makeAcceptTermsMock()) {
  vi.mocked(hooks.useAcceptTerms).mockReturnValue(
    acceptMock as unknown as ReturnType<typeof hooks.useAcceptTerms>,
  );
  return mount(Welkom);
}

async function tickCheckbox(wrapper: ReturnType<typeof mount>) {
  const checkbox = wrapper.find('nldd-checkbox-field');
  checkbox.element.dispatchEvent(
    new CustomEvent('change', { detail: { checked: true } }),
  );
  await wrapper.vm.$nextTick();
}

describe('Welkom', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the terms card', () => {
    const wrapper = mountWelkom();
    expect(wrapper.text()).toContain("risico's");
  });

  it('does not accept while the checkbox is unchecked', async () => {
    const acceptMock = makeAcceptTermsMock();
    const wrapper = mountWelkom(acceptMock);

    await wrapper.find('nldd-button[appearance="primary"]').trigger('click');
    await flushPromises();

    expect(acceptMock.mutateAsync).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('accepting the terms navigates home', async () => {
    const acceptMock = makeAcceptTermsMock();
    const wrapper = mountWelkom(acceptMock);

    await tickCheckbox(wrapper);
    await wrapper.find('nldd-button[appearance="primary"]').trigger('click');
    await flushPromises();

    expect(acceptMock.mutateAsync).toHaveBeenCalledWith({ version: 1 });
    expect(mockReplace).toHaveBeenCalledWith('/');
  });

  // There is no menu here: every page in it is closed until the terms are accepted.
  it('offers the way out for whoever does not accept', async () => {
    await mountWelkom().get('nldd-button[text="Uitloggen"]').trigger('click');
    expect(logoutMutate).toHaveBeenCalledOnce();
  });

  it('stays on the page and shows the error when accepting fails', async () => {
    const acceptMock = makeAcceptTermsMock({
      mutateAsync: vi.fn().mockRejectedValue(new Error('boom')),
      isError: ref(true),
    });
    const wrapper = mountWelkom(acceptMock);

    await tickCheckbox(wrapper);
    await wrapper.find('nldd-button[appearance="primary"]').trigger('click');
    await flushPromises();

    expect(mockReplace).not.toHaveBeenCalled();
    expect(wrapper.find('nldd-banner[variant="critical"]').attributes('text')).toContain('Er is iets misgegaan');
  });
});
