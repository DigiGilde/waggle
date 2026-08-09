import { mount, type VueWrapper } from '@vue/test-utils';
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

function dispatchThemeChange(wrapper: VueWrapper, theme: string) {
  const group = wrapper
    .findAll('nldd-radio-button-group')
    .find((g) => g.attributes('name') === 'theme')!;
  group.element.dispatchEvent(
    new CustomEvent('change', { detail: { checked: true, value: theme }, bubbles: true }),
  );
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

  it('reads the sync interval off the radio group detail', async () => {
    const { wrapper, onChange } = mountPanel();
    // Dispatch on the host that carries the handler, never a descendant.
    const groups = wrapper.findAll('nldd-radio-button-group');
    const group = groups.find((g) => g.attributes('name') === 'sync-interval')!;
    group.element.dispatchEvent(
      new CustomEvent('change', { detail: { value: '3600' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();
    expect(onChange).toHaveBeenCalledWith({ sync_interval_seconds: 3600 });
  });

  it('offers three presets, as Thema does', () => {
    const { wrapper } = mountPanel();
    const group = wrapper
      .findAll('nldd-radio-button-group')
      .find((g) => g.attributes('name') === 'sync-interval')!;
    const labels = group.findAll('nldd-radio-button-field').map((f) => f.attributes('label'));
    expect(labels).toEqual(['1 minuut', '5 minuten', '1 uur']);
  });

  it('maps the radio group value onto the desktop-app flag', async () => {
    const { wrapper, onChange } = mountPanel();
    const groups = wrapper.findAll('nldd-radio-button-group');
    const group = groups.find((g) => g.attributes('name') === 'open-links-in-desktop-app')!;
    group.element.dispatchEvent(
      new CustomEvent('change', { detail: { checked: true, value: 'app' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();
    expect(onChange).toHaveBeenCalledWith({ open_links_in_desktop_app: true });
  });

  it('reads the theme off the radio group and applies it immediately', async () => {
    const { wrapper, onChange } = mountPanel();
    dispatchThemeChange(wrapper, 'dark');
    await wrapper.vm.$nextTick();
    expect(onChange).toHaveBeenCalledWith({ theme: 'dark' });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('reverts the applied theme to the server value when a save fails', async () => {
    const { wrapper } = mountPanel();
    dispatchThemeChange(wrapper, 'dark');
    await wrapper.vm.$nextTick();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    // SETTINGS.theme ('system') never advanced, since props.value only moves on
    // a successful PUT - so the revert lands back on 'system'.
    await wrapper.setProps({ failed: true });
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it('carries the link hint as help text rather than a sighted-only label', () => {
    const { wrapper } = mountPanel();
    expect(wrapper.get('nldd-form-field-help-text').text()).toContain('desktop-app');
  });
});
