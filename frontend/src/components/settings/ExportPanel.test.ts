import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';
import ExportPanel from './ExportPanel.vue';
import * as meApi from '../../api/me';

describe('ExportPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.assign(URL, {
      createObjectURL: vi.fn().mockReturnValue('blob:mock'),
      revokeObjectURL: vi.fn(),
    });
    // Provide a clipboard mock for RecoveryKeyModal if it mounts
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      writable: true,
      configurable: true,
    });
  });

  it('plain export triggers blob download without showing modal', async () => {
    vi.spyOn(meApi, 'exportData').mockResolvedValue({
      filename: 'waggle-export-2026-04-27.json',
      bundle: { format_version: 1, encrypted: false, exported_at: 'x', data: { cards: [], settings: {} } },
      recovery_key: null,
    });

    const wrapper = mount(ExportPanel);
    const button = wrapper.find('nldd-button[appearance="primary"]');
    await button.trigger('click');

    // Wait for async
    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    expect(meApi.exportData).toHaveBeenCalledWith({ encrypt: false });
    expect(URL.createObjectURL).toHaveBeenCalled();

    // RecoveryKeyModal is NOT shown - role="alertdialog" should be absent
    expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false);
  });

  it('encrypted export shows recovery key modal', async () => {
    vi.spyOn(meApi, 'exportData').mockResolvedValue({
      filename: 'waggle-export-2026-04-27.json',
      bundle: { format_version: 1, encrypted: true, cipher: 'aes-256-gcm', nonce: 'AAAAAAAAAAAAAAAA', ciphertext: 'abc' },
      recovery_key: 'GENERATED-KEY-XYZ',
    });

    const wrapper = mount(ExportPanel);
    // Check the encrypt checkbox via the nldd-checkbox-field custom event
    const checkbox = wrapper.find('nldd-checkbox-field');
    checkbox.element.dispatchEvent(
      new CustomEvent('change', { detail: { checked: true }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();

    const button = wrapper.find('nldd-button[appearance="primary"]');
    await button.trigger('click');

    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    expect(wrapper.text()).toContain('GENERATED-KEY-XYZ');
  });

  it('shows error message when export fails', async () => {
    vi.spyOn(meApi, 'exportData').mockRejectedValue(new Error('Export mislukt'));

    const wrapper = mount(ExportPanel);
    const button = wrapper.find('nldd-button[appearance="primary"]');
    await button.trigger('click');

    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    // nldd-banner derives role="alert" from variant at runtime; the happy-dom
    // stub never boots, so assert on what we hand it.
    const banner = wrapper.find('nldd-banner[variant="critical"]');
    expect(banner.exists()).toBe(true);
    expect(banner.attributes('text')).toBe('Export mislukt');
  });
});
