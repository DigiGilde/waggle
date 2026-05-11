import { mount } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import RecoveryKeyModal from './RecoveryKeyModal.vue';

const TEST_KEY = 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH-IIII-JJJJ-KK';

describe('RecoveryKeyModal', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      writable: true,
      configurable: true,
    });
  });

  it('shows the recovery key', () => {
    const wrapper = mount(RecoveryKeyModal, {
      props: {
        recoveryKey: TEST_KEY,
        onConfirmDownload: vi.fn(),
        onCancel: vi.fn(),
      },
    });
    expect(wrapper.text()).toContain(TEST_KEY);
  });

  it('download button is disabled until confirmation checkbox is checked', () => {
    const wrapper = mount(RecoveryKeyModal, {
      props: {
        recoveryKey: TEST_KEY,
        onConfirmDownload: vi.fn(),
        onCancel: vi.fn(),
      },
    });
    // nldd-button is a Lit-stub in happy-dom: Vue's :disabled binding becomes
    // an attribute string ("" or "true") on the host. Both indicate disabled.
    const downloadBtn = wrapper.find('nldd-button[text="Download bestand"]');
    const disabledAttr = downloadBtn.attributes('disabled');
    expect(disabledAttr === '' || disabledAttr === 'true').toBe(true);
  });

  it('clicking copy button auto-checks the confirmation checkbox', async () => {
    const wrapper = mount(RecoveryKeyModal, {
      props: {
        recoveryKey: TEST_KEY,
        onConfirmDownload: vi.fn(),
        onCancel: vi.fn(),
      },
    });
    const checkbox = wrapper.find('input[type="checkbox"]');
    expect((checkbox.element as HTMLInputElement).checked).toBe(false);

    const copyBtn = wrapper.find('nldd-button[variant="neutral-tinted"]');
    await copyBtn.trigger('click');

    await wrapper.vm.$nextTick();
    expect((wrapper.vm as { confirmed: boolean }).confirmed).toBe(true);

    const downloadBtn = wrapper.find('nldd-button[text="Download bestand"]');
    const disabledAttr = downloadBtn.attributes('disabled');
    expect(disabledAttr === undefined || disabledAttr === 'false').toBe(true);
  });

  it('clicking download triggers callback when confirmed', async () => {
    const onConfirmDownload = vi.fn();
    const wrapper = mount(RecoveryKeyModal, {
      props: {
        recoveryKey: TEST_KEY,
        onConfirmDownload,
        onCancel: vi.fn(),
      },
    });
    const checkbox = wrapper.find('input[type="checkbox"]');
    await checkbox.setValue(true);
    await checkbox.trigger('change');
    await wrapper.vm.$nextTick();

    const downloadBtn = wrapper.find('nldd-button[text="Download bestand"]');
    await downloadBtn.trigger('click');
    expect(onConfirmDownload).toHaveBeenCalledOnce();
  });

  it('clicking download does nothing when not confirmed', async () => {
    const onConfirmDownload = vi.fn();
    const wrapper = mount(RecoveryKeyModal, {
      props: {
        recoveryKey: TEST_KEY,
        onConfirmDownload,
        onCancel: vi.fn(),
      },
    });
    const downloadBtn = wrapper.find('nldd-button[text="Download bestand"]');
    await downloadBtn.trigger('click');
    expect(onConfirmDownload).not.toHaveBeenCalled();
  });

  it('close event on nldd-modal-dialog triggers onCancel', async () => {
    const onCancel = vi.fn();
    const wrapper = mount(RecoveryKeyModal, {
      props: {
        recoveryKey: TEST_KEY,
        onConfirmDownload: vi.fn(),
        onCancel,
      },
    });
    // Simulate NLDD's 'close' event (fired after Escape or backdrop click).
    const dialog = wrapper.find('nldd-modal-dialog');
    await dialog.trigger('close');
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
