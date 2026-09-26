import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import { ApiError } from '../api/client';

const isError = ref(false);
const error = ref<Error | null>(null);

vi.mock('../api/hooks', () => ({
  useMe: () => ({
    isError,
    error,
  }),
}));

import BackendStatusBanner from './BackendStatusBanner.vue';

describe('BackendStatusBanner', () => {
  beforeEach(() => {
    isError.value = false;
    error.value = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders nothing when useMe has no error', () => {
    const wrapper = mount(BackendStatusBanner);
    expect(wrapper.find('[data-testid="backend-status-banner"]').exists()).toBe(false);
  });

  it('renders nothing when useMe returns 401 (expected when not logged in)', () => {
    isError.value = true;
    error.value = new ApiError(401, null, 'Unauthorized');
    const wrapper = mount(BackendStatusBanner);
    expect(wrapper.find('[data-testid="backend-status-banner"]').exists()).toBe(false);
  });

  it('renders nothing when useMe returns 403', () => {
    isError.value = true;
    error.value = new ApiError(403, null, 'Forbidden');
    const wrapper = mount(BackendStatusBanner);
    expect(wrapper.find('[data-testid="backend-status-banner"]').exists()).toBe(false);
  });

  it('renders the 503-specific message on Service Unavailable', () => {
    isError.value = true;
    error.value = new ApiError(503, null, 'Service Unavailable');
    const wrapper = mount(BackendStatusBanner);
    const banner = wrapper.find('[data-testid="backend-status-banner"]');
    expect(banner.exists()).toBe(true);
    expect(banner.attributes('text')).toMatch(/tijdelijk niet bereikbaar/i);
  });

  it('renders a generic-5xx message on 500-class status codes other than 503', () => {
    isError.value = true;
    error.value = new ApiError(500, null, 'Server Error');
    const wrapper = mount(BackendStatusBanner);
    const banner = wrapper.find('[data-testid="backend-status-banner"]');
    expect(banner.exists()).toBe(true);
    expect(banner.attributes('text')).toMatch(/onverwachte fout in waggle/i);
    expect(banner.attributes('text')).toMatch(/HTTP 500/);
  });

  it('renders the network-error message when the error is not an ApiError', () => {
    isError.value = true;
    error.value = new TypeError('Failed to fetch');
    const wrapper = mount(BackendStatusBanner);
    const banner = wrapper.find('[data-testid="backend-status-banner"]');
    expect(banner.exists()).toBe(true);
    expect(banner.attributes('text')).toMatch(/geen verbinding met waggle/i);
  });

  it('exposes a stable test-id so e2e tests can target the banner', () => {
    isError.value = true;
    error.value = new ApiError(503, null, 'Service Unavailable');
    const wrapper = mount(BackendStatusBanner);
    expect(wrapper.find('[data-testid="backend-status-banner"]').exists()).toBe(true);
  });
});
