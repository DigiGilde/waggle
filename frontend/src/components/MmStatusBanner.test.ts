import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import type { AccountStatusResponse } from '../types/api';

const accountsRef = ref<{ accounts: AccountStatusResponse[] } | undefined>(undefined);
const meRef = ref<
  { authenticated: boolean; dry_run?: boolean; terms_accepted?: boolean } | undefined
>(undefined);
const routePath = ref<string>('/nog-te-doen');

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
    routePath.value = '/nog-te-doen';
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

  it('renders expired-message on Nog te doen when MM status is "expired"', () => {
    accountsRef.value = { accounts: [mkAccount({ status: 'expired' })] };
    routePath.value = '/nog-te-doen';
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

  it('points a user without any connected server to Instellingen', () => {
    // The state a brand-new user lands in right after accepting the terms:
    // authenticated, terms accepted, zero connected Mattermost servers.
    meRef.value = { authenticated: true, terms_accepted: true };
    accountsRef.value = { accounts: [] };
    routePath.value = '/nog-te-doen';
    const wrapper = mount(MmStatusBanner);
    const banner = wrapper.find('[role="status"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toMatch(/geen Mattermost-account/i);
    expect(banner.find('a').attributes('href')).toBe('/instellingen');
  });

  it('hides the no-server banner while terms are not yet accepted', () => {
    meRef.value = { authenticated: true, terms_accepted: false };
    accountsRef.value = { accounts: [] };
    routePath.value = '/nog-te-doen';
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

  it('names the affected server when more than one server is connected', () => {
    accountsRef.value = {
      accounts: [
        mkAccount({ id: 'a1', label: 'Werk', status: 'ok' }),
        mkAccount({ id: 'a2', label: 'Privé', status: 'expired' }),
      ],
    };
    routePath.value = '/nog-te-doen';
    const wrapper = mount(MmStatusBanner);
    const banner = wrapper.find('[role="status"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain('Privé');
    expect(banner.text()).not.toContain('Werk');
  });

  it('keeps the single-server wording when only one server is connected', () => {
    accountsRef.value = { accounts: [mkAccount({ status: 'expired' })] };
    routePath.value = '/nog-te-doen';
    const wrapper = mount(MmStatusBanner);
    const banner = wrapper.find('[role="status"]');
    expect(banner.text()).toMatch(/verlopen/i);
    expect(banner.text()).not.toContain('Werk');
  });

  it('renders both banners stacked when DRY_RUN and MM status both apply', () => {
    meRef.value = { authenticated: true, dry_run: true };
    accountsRef.value = { accounts: [mkAccount({ status: 'expired' })] };
    routePath.value = '/nog-te-doen';
    const wrapper = mount(MmStatusBanner);
    const banners = wrapper.findAll('[role="status"]');
    expect(banners).toHaveLength(2);
    expect(banners[0].text()).toMatch(/test-modus/i);
    expect(banners[1].text()).toMatch(/verlopen/i);
  });
});
