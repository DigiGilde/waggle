import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Toast from './Toast.vue';

describe('Toast', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders message + dismiss button', () => {
    const onDismiss = vi.fn();
    const wrapper = mount(Toast, {
      props: {
        toast: { id: 'a', message: 'Voltooid' },
        onDismiss,
      },
    });
    expect(wrapper.text()).toContain('Voltooid');
    const dismissBtn = wrapper.find('button[aria-label="Sluit melding"]');
    expect(dismissBtn.exists()).toBe(true);
  });

  it('renders no inline icon when no variant set', () => {
    const wrapper = mount(Toast, {
      props: {
        toast: { id: 'a', message: 'Neutraal' },
        onDismiss: vi.fn(),
      },
    });
    // Only the dismiss-icon should be present, no variant-icon.
    const icons = wrapper.findAll('nldd-icon');
    expect(icons).toHaveLength(1);
    expect(icons[0].attributes('name')).toBe('dismiss');
  });

  it('renders variant icon for success', () => {
    const wrapper = mount(Toast, {
      props: {
        toast: { id: 'a', message: 'OK', variant: 'success' },
        onDismiss: vi.fn(),
      },
    });
    const icon = wrapper.find('nldd-icon[name="success"]');
    expect(icon.exists()).toBe(true);
  });

  it('renders variant icon for error', () => {
    const wrapper = mount(Toast, {
      props: {
        toast: { id: 'a', message: 'Fout', variant: 'error' },
        onDismiss: vi.fn(),
      },
    });
    expect(wrapper.find('nldd-icon[name="error"]').exists()).toBe(true);
  });

  it('renders action button when actionLabel + onAction provided', async () => {
    const onAction = vi.fn();
    const onDismiss = vi.fn();
    const wrapper = mount(Toast, {
      props: {
        toast: {
          id: 'a',
          message: 'Voltooid',
          actionLabel: 'Ongedaan maken',
          onAction,
        },
        onDismiss,
      },
    });
    const btn = wrapper.find('nldd-button[text="Ongedaan maken"]');
    expect(btn.exists()).toBe(true);
    await btn.trigger('click');
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith('a');
  });

  it('auto-dismisses after durationMs', async () => {
    const onDismiss = vi.fn();
    mount(Toast, {
      props: {
        toast: { id: 'a', message: 'x', durationMs: 500 },
        onDismiss,
      },
    });
    expect(onDismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(onDismiss).toHaveBeenCalledWith('a');
  });

  it('clicking dismiss removes the toast', async () => {
    const onDismiss = vi.fn();
    const wrapper = mount(Toast, {
      props: {
        toast: { id: 'a', message: 'x', durationMs: 5000 },
        onDismiss,
      },
    });
    await wrapper.find('button[aria-label="Sluit melding"]').trigger('click');
    expect(onDismiss).toHaveBeenCalledWith('a');
  });

  it('does NOT auto-dismiss when durationMs is 0', async () => {
    const onDismiss = vi.fn();
    mount(Toast, {
      props: {
        toast: { id: 'a', message: 'persistent', durationMs: 0 },
        onDismiss,
      },
    });
    vi.advanceTimersByTime(60_000);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('clicking action cancels the auto-dismiss timer', async () => {
    const onAction = vi.fn();
    const onDismiss = vi.fn();
    const wrapper = mount(Toast, {
      props: {
        toast: {
          id: 'a',
          message: 'x',
          durationMs: 1000,
          actionLabel: 'Ongedaan maken',
          onAction,
        },
        onDismiss,
      },
    });
    await wrapper.find('nldd-button[text="Ongedaan maken"]').trigger('click');
    // Action fired exactly once, dismiss called exactly once.
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);

    // Wait past durationMs - no second dismiss should fire.
    vi.advanceTimersByTime(2000);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
