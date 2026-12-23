import { mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setShortcutsEnabled, shortcutsEnabled } from '../../lib/shortcuts';
import type { Settings } from '../../types/api';
import PreferencesPanel from './PreferencesPanel.vue';

const SETTINGS: Settings = {
  theme: 'system',
  sync_interval_seconds: 300,
  open_links_in_desktop_app: false,
  shortcuts_enabled: true,
};

function mountPanel(
  overrides: Partial<{ pending: boolean; paused: boolean; failed: boolean }> = {},
) {
  const onChange = vi.fn();
  const onRetry = vi.fn();
  const wrapper = mount(PreferencesPanel, {
    props: {
      value: SETTINGS, onChange, onRetry,
      pending: false, paused: false, failed: false,
      ...overrides,
    },
  });
  return { wrapper, onChange, onRetry };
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
  afterEach(() => setShortcutsEnabled(true));

  it('keeps a live region per field, mounted before any text arrives', () => {
    const { wrapper } = mountPanel();
    const regions = wrapper.findAll('[role="status"]');
    // One per field: Sync-interval, Thema, links, Sneltoetsen, per team, spellingscontrole.
    expect(regions).toHaveLength(6);
    regions.forEach((r) => expect(r.text()).toBe(''));
  });

  // A save that finishes in a blink should say nothing: the control has already
  // moved, so the flash is noise.
  it('stays quiet while a quick save is in flight', async () => {
    vi.useFakeTimers();
    const { wrapper } = mountPanel();
    dispatchThemeChange(wrapper, 'dark');
    await wrapper.setProps({ pending: true });
    vi.advanceTimersByTime(600);
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).not.toContain('Opslaan...');
    vi.useRealTimers();
  });

  // The notice belongs beside the control you touched, not at the foot of the
  // card where it could be about any of the three.
  it('announces a slow save at the field being changed', async () => {
    vi.useFakeTimers();
    const { wrapper } = mountPanel();
    dispatchThemeChange(wrapper, 'dark');
    await wrapper.setProps({ pending: true });
    vi.advanceTimersByTime(1000);
    await wrapper.vm.$nextTick();

    const regions = wrapper.findAll('[role="status"]');
    const speaking = regions.flatMap((r, i) => (r.text() === '' ? [] : [i]));
    // Second of the three fields, in source order: Sync-interval, Thema, links.
    expect(speaking).toEqual([1]);
    expect(regions[1].text()).toContain('Opslaan...');
    vi.useRealTimers();
  });

  // Offline the mutation is paused, never started: "Opslaan..." would claim
  // something that is not happening, and no error will ever arrive.
  it('says it is waiting for a connection rather than saving', async () => {
    const { wrapper } = mountPanel();
    dispatchThemeChange(wrapper, 'dark');
    await wrapper.setProps({ pending: true, paused: true });
    expect(wrapper.text()).toContain('Wachten op verbinding');
    expect(wrapper.text()).not.toContain('Opslaan...');
  });

  it('surfaces a failed save, which used to be silent', () => {
    const { wrapper } = mountPanel({ failed: true });
    expect(wrapper.find('nldd-banner[variant="critical"]').attributes('text'))
      .toBe('Opslaan mislukt');
  });

  // Saving happens on change, so re-picking the same value fires nothing:
  // without this button a failed save has no way back.
  it('offers a retry that resends the failed save', async () => {
    const { wrapper, onRetry } = mountPanel({ failed: true });

    await wrapper.find('nldd-button[text="Opnieuw proberen"]').trigger('click');
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('has no retry to press while nothing has failed', () => {
    const { wrapper } = mountPanel();
    expect(wrapper.find('nldd-button[text="Opnieuw proberen"]').exists()).toBe(false);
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
    expect(wrapper.get('nldd-form-field[label="Mattermost-links openen in"]').attributes('help-text')).toContain('desktop-app');
  });

  it('saves shortcuts_enabled=false when the checkbox is unchecked', async () => {
    const { wrapper, onChange } = mountPanel();
    const box = wrapper.find('nldd-checkbox-field[label="Sneltoetsen met lettertoetsen"]');
    expect(box.exists()).toBe(true);

    // NLDD elements are stubs in vitest: dispatch the CustomEvent at the host
    // carrying the handler (events do not reliably bubble through nldd-*).
    box.element.dispatchEvent(new CustomEvent('change', { detail: { checked: false } }));

    expect(onChange).toHaveBeenCalledWith({ shortcuts_enabled: false });
  });

  it('applies the shortcuts setting immediately, ahead of the PUT', () => {
    const { wrapper } = mountPanel();
    const box = wrapper.find('nldd-checkbox-field[label="Sneltoetsen met lettertoetsen"]');
    box.element.dispatchEvent(new CustomEvent('change', { detail: { checked: false } }));
    expect(shortcutsEnabled.value).toBe(false);
  });

  it('reverts the applied shortcuts setting to the server value when a save fails', async () => {
    const { wrapper } = mountPanel();
    const box = wrapper.find('nldd-checkbox-field[label="Sneltoetsen met lettertoetsen"]');
    box.element.dispatchEvent(new CustomEvent('change', { detail: { checked: false } }));
    expect(shortcutsEnabled.value).toBe(false);

    // SETTINGS.shortcuts_enabled (true) never advanced, since props.value only
    // moves on a successful PUT - so the revert lands back on true.
    await wrapper.setProps({ failed: true });
    expect(shortcutsEnabled.value).toBe(true);
  });

  it('saves once when the checkbox field passes its inner change on too', () => {
    const { wrapper, onChange } = mountPanel();
    for (const label of [
      'Sneltoetsen met lettertoetsen',
      'Groepeer Postvak en Meelezen per team',
      'Spellingscontrole bij typen',
    ]) {
      onChange.mockClear();
      const field = wrapper.get(`nldd-checkbox-field[label="${label}"]`).element;
      field.dispatchEvent(new CustomEvent('change', { detail: { checked: false } }));
      // The stub has no shadow root to send the inner event from.
      const inner = new CustomEvent('change', { detail: { checked: false } });
      inner.composedPath = () => [document.createElement('nldd-checkbox'), field];
      field.dispatchEvent(inner);
      expect(onChange).toHaveBeenCalledTimes(1);
    }
  });

  describe('group by team', () => {
    const LABEL = 'nldd-checkbox-field[label="Groepeer Postvak en Meelezen per team"]';

    it('is off by default, without a "false" attribute NLDD would read as checked', () => {
      const { wrapper } = mountPanel();
      expect(wrapper.get(LABEL).attributes('checked')).toBeUndefined();
    });

    it('shows the stored value', () => {
      const wrapper = mount(PreferencesPanel, {
        props: {
          value: { ...SETTINGS, group_unread_by_team: true },
          onChange: vi.fn(), onRetry: vi.fn(),
          pending: false, paused: false, failed: false,
        },
      });
      expect(wrapper.get(LABEL).attributes('checked')).toBeDefined();
    });

    it('saves group_unread_by_team through the settings write', () => {
      const { wrapper, onChange } = mountPanel();
      wrapper.get(LABEL).element.dispatchEvent(new CustomEvent('change', { detail: { checked: true } }));
      expect(onChange).toHaveBeenCalledWith({ group_unread_by_team: true });
    });
  });

  describe('spell check', () => {
    const LABEL = 'nldd-checkbox-field[label="Spellingscontrole bij typen"]';

    function mountWith(spellcheck_enabled: boolean) {
      const onChange = vi.fn();
      const wrapper = mount(PreferencesPanel, {
        props: {
          value: { ...SETTINGS, spellcheck_enabled },
          onChange, onRetry: vi.fn(),
          pending: false, paused: false, failed: false,
        },
      });
      return { wrapper, onChange };
    }

    it('shows the stored value, without a "false" attribute NLDD would read as checked', () => {
      expect(mountWith(true).wrapper.get(LABEL).attributes('checked')).toBeDefined();
      expect(mountWith(false).wrapper.get(LABEL).attributes('checked')).toBeUndefined();
    });

    it('saves spellcheck_enabled through the settings write', () => {
      const { wrapper, onChange } = mountWith(true);
      wrapper.get(LABEL).element.dispatchEvent(new CustomEvent('change', { detail: { checked: false } }));
      expect(onChange).toHaveBeenCalledWith({ spellcheck_enabled: false });
    });
  });
});
