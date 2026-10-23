import { flushPromises, mount } from '@vue/test-utils';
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
    // nldd-checkbox-field is a bare stub here: :checked lands as an attribute.
    const checkbox = wrapper.find('nldd-checkbox-field');
    const checkedAttr = checkbox.attributes('checked');
    expect(checkedAttr === undefined || checkedAttr === 'false').toBe(true);

    const copyBtn = wrapper.find('nldd-button[appearance="neutral-tinted"]');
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
    // Dispatch on the host that carries the handler: events do not reliably
    // bubble through an nldd-* ancestor in happy-dom.
    const checkbox = wrapper.find('nldd-checkbox-field');
    checkbox.element.dispatchEvent(
      new CustomEvent('change', { detail: { checked: true, value: '' }, bubbles: true }),
    );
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

  it('closing the window triggers onCancel', async () => {
    const onCancel = vi.fn();
    const wrapper = mount(RecoveryKeyModal, {
      props: {
        recoveryKey: TEST_KEY,
        onConfirmDownload: vi.fn(),
        onCancel,
      },
      attachTo: document.body,
    });
    // Escape, the backdrop click and the close button all reach the shared
    // Modal as nldd-window's `close`; RecoveryKeyModal wires that to onCancel.
    // Modal opens the window a microtask after mount; hide() no-ops before that.
    await flushPromises();
    (wrapper.get('nldd-window').element as HTMLElement & { hide: () => void }).hide();
    await wrapper.vm.$nextTick();
    expect(onCancel).toHaveBeenCalledOnce();
    wrapper.unmount();
  });
});
