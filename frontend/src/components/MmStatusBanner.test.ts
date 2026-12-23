import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import type { AccountStatusResponse } from '../types/api';

const accountsRef = ref<{ accounts: AccountStatusResponse[] } | undefined>(undefined);
const meRef = ref<
  { authenticated: boolean; terms_accepted?: boolean } | undefined
>(undefined);
const routeName = ref<string>('nog-te-doen');
const push = vi.fn();

vi.mock('../api/hooks', () => ({
  useAccounts: () => ({
    data: accountsRef,
    isLoading: ref(false),
  }),
  useMe: () => ({
    data: meRef,
    isLoading: ref(false),
  }),
}));

vi.mock('vue-router', async () => {
  const actual = await vi.importActual<typeof import('vue-router')>('vue-router');
  return {
    ...actual,
    useRoute: () => ({ name: routeName.value }),
    useRouter: () => ({ push }),
  };
});

import MmStatusBanner from './MmStatusBanner.vue';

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
    last_verified_at: null,
    ...overrides,
  };
}

describe('MmStatusBanner', () => {
  beforeEach(() => {
    accountsRef.value = undefined;
    meRef.value = { authenticated: true };
    routeName.value = 'nog-te-doen';
    push.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const statusBanner = (w: ReturnType<typeof mount>) => w.find('[data-testid="mm-status-banner"]');
  const noAccountBanner = (w: ReturnType<typeof mount>) =>
    w.find('[data-testid="mm-no-account-banner"]');

  it('renders nothing when accounts have not loaded yet', () => {
    const wrapper = mount(MmStatusBanner);
    expect(wrapper.find('nldd-banner').exists()).toBe(false);
  });

  it('renders nothing when MM status is "ok"', () => {
    accountsRef.value = { accounts: [mkAccount({ status: 'ok' })] };
    const wrapper = mount(MmStatusBanner);
    expect(wrapper.find('nldd-banner').exists()).toBe(false);
  });

  it('renders expired-message on Nog te doen when MM status is "expired"', async () => {
    accountsRef.value = { accounts: [mkAccount({ status: 'expired' })] };
    routeName.value = 'nog-te-doen';
    const wrapper = mount(MmStatusBanner);
    const banner = statusBanner(wrapper);
    expect(banner.exists()).toBe(true);
    expect(banner.attributes('text')).toMatch(/verlopen/i);
    const button = banner.get('nldd-button');
    expect(button.attributes('text')).toBe('Instellingen openen');
    await button.trigger('click');
    expect(push).toHaveBeenCalledWith('/instellingen');
  });

  it('renders error-message on ReadingList when MM status is "error"', () => {
    accountsRef.value = { accounts: [mkAccount({ status: 'error' })] };
    routeName.value = 'reading-list';
    const wrapper = mount(MmStatusBanner);
    const banner = statusBanner(wrapper);
    expect(banner.exists()).toBe(true);
    expect(banner.attributes('text')).toMatch(/fout/i);
  });

  it.each(['postvak', 'meelezen', 'nog-te-doen', 'reading-list', 'channels', 'channel', 'search'])(
    'shows on the %s route',
    (name) => {
      accountsRef.value = { accounts: [mkAccount({ status: 'expired' })] };
      routeName.value = name;
      expect(statusBanner(mount(MmStatusBanner)).exists()).toBe(true);
    },
  );

  it('hides on /instellingen route even when status is expired', () => {
    accountsRef.value = { accounts: [mkAccount({ status: 'expired' })] };
    routeName.value = 'settings';
    const wrapper = mount(MmStatusBanner);
    expect(wrapper.find('nldd-banner').exists()).toBe(false);
  });

  it('hides on /inloggen route', () => {
    accountsRef.value = { accounts: [mkAccount({ status: 'expired' })] };
    routeName.value = 'login';
    const wrapper = mount(MmStatusBanner);
    expect(wrapper.find('nldd-banner').exists()).toBe(false);
  });

  it('points a user without any connected server to Instellingen', async () => {
    // The state a brand-new user lands in right after accepting the terms:
    // authenticated, terms accepted, zero connected Mattermost servers.
    meRef.value = { authenticated: true, terms_accepted: true };
    accountsRef.value = { accounts: [] };
    routeName.value = 'nog-te-doen';
    const wrapper = mount(MmStatusBanner);
    const banner = noAccountBanner(wrapper);
    expect(banner.exists()).toBe(true);
    expect(banner.attributes('text')).toMatch(/geen Mattermost-account/i);
    await banner.get('nldd-button').trigger('click');
    expect(push).toHaveBeenCalledWith('/instellingen');
  });

  it('hides the no-server banner while terms are not yet accepted', () => {
    meRef.value = { authenticated: true, terms_accepted: false };
    accountsRef.value = { accounts: [] };
    routeName.value = 'nog-te-doen';
    const wrapper = mount(MmStatusBanner);
    expect(wrapper.find('nldd-banner').exists()).toBe(false);
  });

  it('names the affected server when more than one server is connected', () => {
    accountsRef.value = {
      accounts: [
        mkAccount({ id: 'a1', label: 'Werk', status: 'ok' }),
        mkAccount({ id: 'a2', label: 'Privé', status: 'expired' }),
      ],
    };
    routeName.value = 'nog-te-doen';
    const wrapper = mount(MmStatusBanner);
    const text = statusBanner(wrapper).attributes('text');
    expect(text).toContain('Privé');
    expect(text).not.toContain('Werk');
  });

  it('keeps the single-server wording when only one server is connected', () => {
    accountsRef.value = { accounts: [mkAccount({ status: 'expired' })] };
    routeName.value = 'nog-te-doen';
    const wrapper = mount(MmStatusBanner);
    const text = statusBanner(wrapper).attributes('text');
    expect(text).toMatch(/verlopen/i);
    expect(text).not.toContain('Werk');
  });
});
