import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Login from './Login.vue';

const routeQuery: Record<string, string> = {};
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: routeQuery }),
}));

vi.mock('../api/config', () => ({
  getClientConfig: vi.fn(),
}));

import * as configApi from '../api/config';

describe('Login', () => {
  let originalLocation: Location;

  beforeEach(() => {
    originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      value: { href: '' },
      writable: true,
      configurable: true,
    });
    vi.restoreAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      value: originalLocation,
      writable: true,
      configurable: true,
    });
    vi.unstubAllEnvs();
    for (const key of Object.keys(routeQuery)) delete routeQuery[key];
  });

  it('renders primary login button', async () => {
    vi.mocked(configApi.getClientConfig).mockResolvedValue({ dev_login_available: false, dev_users: [] });
    const wrapper = mount(Login);
    await flushPromises();
    const btn = wrapper.find('nldd-button[appearance="primary"]');
    expect(btn.exists()).toBe(true);
    expect(btn.attributes('text')).toBe('Inloggen');
  });

  it('primary login button navigates to /api/auth/login', async () => {
    vi.mocked(configApi.getClientConfig).mockResolvedValue({ dev_login_available: false, dev_users: [] });
    const wrapper = mount(Login);
    await flushPromises();
    await wrapper.find('nldd-button[appearance="primary"]').trigger('click');
    expect(window.location.href).toBe('/api/auth/login');
  });

  it('dev button is absent when dev_login_available is false', async () => {
    vi.mocked(configApi.getClientConfig).mockResolvedValue({ dev_login_available: false, dev_users: [] });
    const wrapper = mount(Login);
    await flushPromises();
    expect(wrapper.find('nldd-button[appearance="secondary"]').exists()).toBe(false);
  });

  it('dev button is present when dev_login_available is true', async () => {
    vi.mocked(configApi.getClientConfig).mockResolvedValue({ dev_login_available: true, dev_users: [] });
    const wrapper = mount(Login);
    await flushPromises();
    const devBtn = wrapper.find('nldd-button[appearance="secondary"]');
    expect(devBtn.exists()).toBe(true);
    expect(devBtn.attributes('text')).toBe('Inloggen als synthetic dev-user');
  });

  it('dev button is absent when getClientConfig throws (fail-closed)', async () => {
    vi.mocked(configApi.getClientConfig).mockRejectedValue(new Error('network error'));
    const wrapper = mount(Login);
    await flushPromises();
    expect(wrapper.find('nldd-button[appearance="secondary"]').exists()).toBe(false);
  });

  it('clicking dev button POSTs and navigates to / on success', async () => {
    vi.mocked(configApi.getClientConfig).mockResolvedValue({ dev_login_available: true, dev_users: [] });
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));

    const wrapper = mount(Login);
    await flushPromises();

    await wrapper.find('nldd-button[appearance="secondary"]').trigger('click');
    await flushPromises();

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/auth/login',
      expect.objectContaining({ method: 'POST', credentials: 'include' }),
    );
    expect(window.location.href).toBe('/');
  });

  it('clicking dev button shows error on non-ok response', async () => {
    vi.mocked(configApi.getClientConfig).mockResolvedValue({ dev_login_available: true, dev_users: [] });
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));

    const wrapper = mount(Login);
    await flushPromises();

    await wrapper.find('nldd-button[appearance="secondary"]').trigger('click');
    await flushPromises();

    const banner = wrapper.find('nldd-banner[variant="critical"]');
    expect(banner.attributes('text')).toContain('Dev-login mislukt');
  });

  it('shows the OIDC error from the URL in a banner', async () => {
    Object.assign(routeQuery, { error: 'access_denied', error_description: 'Toegang geweigerd' });
    vi.mocked(configApi.getClientConfig).mockResolvedValue({ dev_login_available: false, dev_users: [] });
    const wrapper = mount(Login);
    await flushPromises();
    expect(wrapper.find('nldd-banner[variant="critical"]').attributes('text')).toBe('Toegang geweigerd');
  });

  it('build-gate off: no /api/config call and no dev button (prod build)', async () => {
    // Simulate a real `vite build`: import.meta.env.DEV=false and
    // VITE_DEV_LOGIN unset. The dev-login affordance must be fully inert -
    // no network call and no secondary button - so a removed guard regresses
    // this (other tests run with DEV=true and would not catch it).
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_DEV_LOGIN', '');
    vi.mocked(configApi.getClientConfig).mockResolvedValue({ dev_login_available: true, dev_users: [] });
    vi.mocked(configApi.getClientConfig).mockClear();

    const wrapper = mount(Login);
    await flushPromises();

    // Button absence is independent of call-count pollution and proves the
    // gate held even though getClientConfig was mocked to return true.
    expect(wrapper.find('nldd-button[appearance="secondary"]').exists()).toBe(false);
    expect(wrapper.find('nldd-button[appearance="primary"]').exists()).toBe(true);
    expect(configApi.getClientConfig).not.toHaveBeenCalled();
  });
});
