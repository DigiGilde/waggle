import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AccountVerwijderd from './AccountVerwijderd.vue';

describe('AccountVerwijderd', () => {
  let originalLocation: Location;

  beforeEach(() => {
    originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      value: { href: '' },
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      value: originalLocation,
      writable: true,
      configurable: true,
    });
    vi.restoreAllMocks();
  });

  it('shows the confirmation heading and explanation', () => {
    const wrapper = mount(AccountVerwijderd);
    expect(wrapper.find('h1').text()).toBe('Account verwijderd');
    expect(wrapper.text()).toContain('definitief verwijderd');
    // Don't claim Keycloak/Mattermost session is killed - we redirect through
    // Keycloak end-session but cannot guarantee the realm tears down the SSO
    // session vs. just showing a confirmation page. Mattermost is never
    // touched at all.
    expect(wrapper.text()).not.toContain('Mattermost');
    expect(wrapper.text()).not.toContain('Keycloak');
  });

  it('renders the success icon', () => {
    const wrapper = mount(AccountVerwijderd);
    const icon = wrapper.find('nldd-icon');
    expect(icon.exists()).toBe(true);
    expect(icon.attributes('icon')).toBe('check-mark-circle');
  });

  it('clicking the login button starts the OIDC flow', async () => {
    const wrapper = mount(AccountVerwijderd);
    const button = wrapper.find('nldd-button[appearance="primary"]');
    expect(button.attributes('text')).toBe('Inloggen met een ander account');

    await button.trigger('click');

    expect(window.location.href).toBe('/api/auth/login');
  });
});
