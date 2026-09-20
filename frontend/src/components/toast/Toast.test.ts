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
    // NLDD's icon-button turns `text` into the aria-label and the tooltip.
    const dismissBtn = wrapper.find('nldd-icon-button[text="Sluit melding"]');
    expect(dismissBtn.exists()).toBe(true);
  });

  it('renders no inline icon when no variant set', () => {
    const wrapper = mount(Toast, {
      props: {
        toast: { id: 'a', message: 'Neutraal' },
        onDismiss: vi.fn(),
      },
    });
    // The dismiss button carries its own icon internally, so a bare nldd-icon
    // in the toast means a variant-icon and there should be none.
    expect(wrapper.findAll('nldd-icon')).toHaveLength(0);
    expect(wrapper.find('nldd-icon-button[text="Sluit melding"]').exists()).toBe(true);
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
    await wrapper.find('nldd-icon-button[text="Sluit melding"]').trigger('click');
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

  it('restarts the countdown animation when the toast is replaced (same id, single slot)', async () => {
    const wrapper = mount(Toast, {
      props: {
        toast: { id: 'status-undo', message: 'Naar doe nu', durationMs: 5000 },
        onDismiss: vi.fn(),
      },
    });

    const fill = wrapper.find('[class*="countdownFill"]').element as HTMLElement;
    // The restart forces a reflow (read offsetWidth between animation:none
    // and animation:'') - that read is the proof the shrink keyframe
    // actually restarts rather than continuing wherever it was.
    const offsetWidthSpy = vi.spyOn(fill, 'offsetWidth', 'get').mockReturnValue(0);

    await wrapper.setProps({
      toast: { id: 'status-undo', message: 'Naar leeslijst', durationMs: 5000 },
    });

    // Same DOM node - proves the single-slot toast wasn't remounted, only updated.
    expect(wrapper.find('[class*="countdownFill"]').element).toBe(fill);
    expect(offsetWidthSpy).toHaveBeenCalled();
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

  // WCAG 2.2.1: a toast someone is reading must not vanish under them.
  it('pauses the auto-dismiss while the pointer is over the toast', async () => {
    const onDismiss = vi.fn();
    const wrapper = mount(Toast, {
      props: { toast: { id: 'a', message: 'x', durationMs: 1000 }, onDismiss },
    });

    vi.advanceTimersByTime(800);
    await wrapper.trigger('mouseenter');
    vi.advanceTimersByTime(10_000);
    expect(onDismiss).not.toHaveBeenCalled();

    await wrapper.trigger('mouseleave');
    vi.advanceTimersByTime(199);
    expect(onDismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDismiss).toHaveBeenCalledWith('a');
  });

  it('pauses the auto-dismiss while focus is inside the toast', async () => {
    const onDismiss = vi.fn();
    const wrapper = mount(Toast, {
      props: { toast: { id: 'a', message: 'x', durationMs: 1000 }, onDismiss },
      attachTo: document.body,
    });

    vi.advanceTimersByTime(900);
    await wrapper.trigger('focusin');
    vi.advanceTimersByTime(10_000);
    expect(onDismiss).not.toHaveBeenCalled();

    await wrapper.trigger('focusout', { relatedTarget: document.body });
    vi.advanceTimersByTime(100);
    expect(onDismiss).toHaveBeenCalledWith('a');
    wrapper.unmount();
  });
});
