import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import type { Settings } from '../../types/api';
import PreferencesPanel from './PreferencesPanel.vue';

const SETTINGS: Settings = {
  theme: 'system',
  sync_interval_seconds: 300,
  open_links_in_desktop_app: false,
};

function mountPanel(overrides: Partial<{ pending: boolean; failed: boolean }> = {}) {
  const onChange = vi.fn();
  const wrapper = mount(PreferencesPanel, {
    props: { value: SETTINGS, onChange, pending: false, failed: false, ...overrides },
  });
  return { wrapper, onChange };
}

describe('PreferencesPanel', () => {
  it('keeps the status region mounted so the live region exists before its text', () => {
    const { wrapper } = mountPanel();
    const status = wrapper.get('[role="status"]');
    expect(status.text()).toBe('');
    expect(status.text()).not.toContain('Opslaan...');
  });

  it('announces a save in progress', () => {
    const { wrapper } = mountPanel({ pending: true });
    expect(wrapper.get('[role="status"]').text()).toContain('Opslaan...');
  });

  it('surfaces a failed save, which used to be silent', () => {
    const { wrapper } = mountPanel({ failed: true });
    expect(wrapper.find('nldd-banner[variant="critical"]').attributes('text'))
      .toBe('Opslaan mislukt. Probeer het opnieuw.');
  });

  it('shows no banner while nothing has failed', () => {
    const { wrapper } = mountPanel();
    expect(wrapper.find('nldd-banner').exists()).toBe(false);
  });

  it('reads the sync interval off the dropdown detail', async () => {
    const { wrapper, onChange } = mountPanel();
    // Dispatch on the host that carries the handler, never the inner <select>.
    const dropdown = wrapper.findAll('nldd-dropdown')[0];
    dropdown.element.dispatchEvent(
      new CustomEvent('change', { detail: { value: '600' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();
    expect(onChange).toHaveBeenCalledWith({ sync_interval_seconds: 600 });
  });

  it('maps the radio group value onto the desktop-app flag', async () => {
    const { wrapper, onChange } = mountPanel();
    const group = wrapper.get('nldd-radio-button-group');
    group.element.dispatchEvent(
      new CustomEvent('change', { detail: { checked: true, value: 'app' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();
    expect(onChange).toHaveBeenCalledWith({ open_links_in_desktop_app: true });
  });

  it('carries the link hint as help text rather than a sighted-only label', () => {
    const { wrapper } = mountPanel();
    expect(wrapper.get('nldd-form-field-help-text').text()).toContain('desktop-app');
  });
});
