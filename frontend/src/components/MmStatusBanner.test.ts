import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import type { AccountStatus } from '../types/api';

const accountsRef = ref<{ accounts: AccountStatus[] } | undefined>(undefined);
const meRef = ref<{ authenticated: boolean; dry_run?: boolean } | undefined>(undefined);
const routePath = ref<string>('/');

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
    useRoute: () => ({ path: routePath.value }),
    RouterLink: {
      props: ['to'],
      template: '<a :href="to"><slot /></a>',
    },
  };
});

import MmStatusBanner from './MmStatusBanner.vue';

function mkAccount(overrides: Partial<AccountStatus> = {}): AccountStatus {
  return {
    provider: 'mattermost',
    connected: true,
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
    routePath.value = '/';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders nothing when accounts have not loaded yet', () => {
    const wrapper = mount(MmStatusBanner);
    expect(wrapper.find('[role="status"]').exists()).toBe(false);
  });

  it('renders nothing when MM status is "ok"', () => {
    accountsRef.value = { accounts: [mkAccount({ status: 'ok' })] };
    const wrapper = mount(MmStatusBanner);
    expect(wrapper.find('[role="status"]').exists()).toBe(false);
  });

  it('renders expired-message on Focus when MM status is "expired"', () => {
    accountsRef.value = { accounts: [mkAccount({ status: 'expired' })] };
    routePath.value = '/';
    const wrapper = mount(MmStatusBanner);
    const banner = wrapper.find('[role="status"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toMatch(/verlopen/i);
    expect(banner.text()).toMatch(/instellingen openen/i);
  });

  it('renders error-message on ReadingList when MM status is "error"', () => {
    accountsRef.value = { accounts: [mkAccount({ status: 'error' })] };
    routePath.value = '/leeslijst';
    const wrapper = mount(MmStatusBanner);
    const banner = wrapper.find('[role="status"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toMatch(/fout/i);
  });

  it('hides on /instellingen route even when status is expired', () => {
    accountsRef.value = { accounts: [mkAccount({ status: 'expired' })] };
    routePath.value = '/instellingen';
    const wrapper = mount(MmStatusBanner);
    expect(wrapper.find('[role="status"]').exists()).toBe(false);
  });

  it('hides on /inloggen route', () => {
    accountsRef.value = { accounts: [mkAccount({ status: 'expired' })] };
    routePath.value = '/inloggen';
    const wrapper = mount(MmStatusBanner);
    expect(wrapper.find('[role="status"]').exists()).toBe(false);
  });

  it('renders DRY_RUN banner on every route when dry_run is true', () => {
    meRef.value = { authenticated: true, dry_run: true };
    accountsRef.value = { accounts: [mkAccount({ status: 'ok' })] };
    routePath.value = '/instellingen';
    const wrapper = mount(MmStatusBanner);
    const banner = wrapper.find('[role="status"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toMatch(/test-modus/i);
  });

  it('renders both banners stacked when DRY_RUN and MM status both apply', () => {
    meRef.value = { authenticated: true, dry_run: true };
    accountsRef.value = { accounts: [mkAccount({ status: 'expired' })] };
    routePath.value = '/';
    const wrapper = mount(MmStatusBanner);
    const banners = wrapper.findAll('[role="status"]');
    expect(banners).toHaveLength(2);
    expect(banners[0].text()).toMatch(/test-modus/i);
    expect(banners[1].text()).toMatch(/verlopen/i);
  });
});
