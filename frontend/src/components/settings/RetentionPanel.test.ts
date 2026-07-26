import { mount } from '@vue/test-utils';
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

describe('RetentionPanel', () => {
  it('stuurt de gekozen periode door', async () => {
    const onChange = vi.fn();
    const wrapper = mount(RetentionPanel, {
      props: { value: BASE, onChange, pending: false },
    });

    wrapper
      .get('[data-test="retention-cards"]')
      .element.dispatchEvent(
        new CustomEvent('change', { detail: { value: '180' } }),
      );

    expect(onChange).toHaveBeenCalledWith({ retention_completed_cards_days: 180 });
  });

  it('stuurt null bij "uit"', async () => {
    const onChange = vi.fn();
    const wrapper = mount(RetentionPanel, {
      props: { value: BASE, onChange, pending: false },
    });

    wrapper
      .get('[data-test="retention-posts"]')
      .element.dispatchEvent(
        new CustomEvent('change', { detail: { value: 'uit' } }),
      );

    expect(onChange).toHaveBeenCalledWith({ retention_finished_posts_days: null });
  });
});
