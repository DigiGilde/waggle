import { ref, computed } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Welkom from './Welkom.vue';

// Mock vue-router so we can assert on router.replace calls.
const mockReplace = vi.fn();
vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: mockReplace }),
}));

// Mock api/hooks to control useMe, useAcceptTerms and useAccounts.
vi.mock('../api/hooks', () => ({
  useMe: vi.fn(),
  useAcceptTerms: vi.fn(),
  useAccounts: vi.fn(),
}));

// Stub AccountPanel so we can trigger its 'connected' event without a
// full QueryClient/API setup.
vi.mock('../components/settings/AccountPanel.vue', () => ({
  default: {
    name: 'AccountPanel',
    props: ['provider'],
    emits: ['connected'],
    template:
      '<div data-testid="account-panel-stub" @click="$emit(\'connected\')">'
      + '<slot name="secondary-action" /></div>',
  },
}));

// Stub TopNav - not relevant for these tests.
vi.mock('../components/topnav/TopNav.vue', () => ({
  default: { name: 'TopNav', template: '<div />' },
}));

import * as hooks from '../api/hooks';

function makeMeData(overrides = {}) {
  return {
    authenticated: true,
    terms_accepted: false,
    ...overrides,
  };
}

function makeAcceptTermsMock(overrides = {}) {
  return {
    mutateAsync: vi.fn().mockResolvedValue({ authenticated: true, terms_accepted: true }),
    isPending: ref(false),
    isError: ref(false),
    ...overrides,
  };
}

describe('Welkom', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: computed(() => ({ accounts: [] })),
      isLoading: ref(false),
    } as ReturnType<typeof hooks.useAccounts>);
  });

  it('shows terms card when terms not yet accepted', () => {
    vi.mocked(hooks.useMe).mockReturnValue({
      data: computed(() => makeMeData({ terms_accepted: false })),
    } as ReturnType<typeof hooks.useMe>);

    vi.mocked(hooks.useAcceptTerms).mockReturnValue(
      makeAcceptTermsMock() as ReturnType<typeof hooks.useAcceptTerms>,
    );

    const wrapper = mount(Welkom);
    expect(wrapper.text()).toContain("risico's");
    expect(wrapper.find('[data-testid="account-panel-stub"]').exists()).toBe(false);
  });

  it('shows AccountPanel step after terms are accepted', () => {
    vi.mocked(hooks.useMe).mockReturnValue({
      data: computed(() => makeMeData({ terms_accepted: true })),
    } as ReturnType<typeof hooks.useMe>);

    vi.mocked(hooks.useAcceptTerms).mockReturnValue(
      makeAcceptTermsMock() as ReturnType<typeof hooks.useAcceptTerms>,
    );

    const wrapper = mount(Welkom);
    expect(wrapper.find('[data-testid="account-panel-stub"]').exists()).toBe(true);
  });

  it('onConnected calls router.replace("/")', async () => {
    vi.mocked(hooks.useMe).mockReturnValue({
      data: computed(() => makeMeData({ terms_accepted: true })),
    } as ReturnType<typeof hooks.useMe>);

    vi.mocked(hooks.useAcceptTerms).mockReturnValue(
      makeAcceptTermsMock() as ReturnType<typeof hooks.useAcceptTerms>,
    );

    const wrapper = mount(Welkom);

    // Trigger 'connected' from the AccountPanel stub (stub emits on click).
    const stub = wrapper.find('[data-testid="account-panel-stub"]');
    await stub.trigger('click');
    await wrapper.vm.$nextTick();

    expect(mockReplace).toHaveBeenCalledWith('/');
  });

  it('"Sla over voor nu" button calls router.replace("/")', async () => {
    vi.mocked(hooks.useMe).mockReturnValue({
      data: computed(() => makeMeData({ terms_accepted: true })),
    } as ReturnType<typeof hooks.useMe>);

    vi.mocked(hooks.useAcceptTerms).mockReturnValue(
      makeAcceptTermsMock() as ReturnType<typeof hooks.useAcceptTerms>,
    );

    const wrapper = mount(Welkom);

    const skipBtn = wrapper.find('nldd-button[text="Sla over voor nu"]');
    expect(skipBtn.exists()).toBe(true);
    await skipBtn.trigger('click');

    expect(mockReplace).toHaveBeenCalledWith('/');
  });
});
