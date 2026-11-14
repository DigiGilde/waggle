import { mount, type VueWrapper } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import RetentionPanel from './RetentionPanel.vue';
import type { Settings } from '../../types/api';

const BASE: Settings = {
  sync_interval_seconds: 300,
  theme: 'system',
  open_links_in_desktop_app: false,
  hints_seen: [],
  retention_finished_posts_days: 90,
  retention_completed_cards_days: 90,
};

/** As nldd-dropdown fires it since 0.21: the select's own change, bubbling. */
function choose(wrapper: VueWrapper, testId: string, value: string) {
  const select = wrapper.get(`[data-test="${testId}"] select`).element as HTMLSelectElement;
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('RetentionPanel', () => {
  it('stuurt de gekozen periode door', async () => {
    const onChange = vi.fn();
    const wrapper = mount(RetentionPanel, {
      props: { value: BASE, onChange, onRetry: vi.fn(), pending: false, paused: false, failed: false },
    });

    choose(wrapper, 'retention-cards', '180');

    expect(onChange).toHaveBeenCalledWith({ retention_completed_cards_days: 180 });
  });

  it('stuurt null bij "uit"', async () => {
    const onChange = vi.fn();
    const wrapper = mount(RetentionPanel, {
      props: { value: BASE, onChange, onRetry: vi.fn(), pending: false, paused: false, failed: false },
    });

    choose(wrapper, 'retention-posts', 'uit');

    expect(onChange).toHaveBeenCalledWith({ retention_finished_posts_days: null });
  });

  // This panel said nothing at all when a save failed - the same silence that
  // was fixed for Voorkeuren, still here because this panel came later.
  it('meldt een mislukte opslag en biedt een nieuwe poging aan', async () => {
    const onRetry = vi.fn();
    const wrapper = mount(RetentionPanel, {
      props: { value: BASE, onChange: vi.fn(), onRetry, pending: false, paused: false, failed: true },
    });

    expect(wrapper.find('nldd-banner[variant="critical"]').attributes('text'))
      .toBe('Opslaan mislukt');

    await wrapper.find('nldd-button[text="Opnieuw proberen"]').trigger('click');
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('toont niets zolang er niets is misgegaan', () => {
    const wrapper = mount(RetentionPanel, {
      props: { value: BASE, onChange: vi.fn(), onRetry: vi.fn(), pending: false, paused: false, failed: false },
    });
    expect(wrapper.find('nldd-banner').exists()).toBe(false);
  });
});
