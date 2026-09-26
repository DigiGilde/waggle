import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

const meRef = ref<{ authenticated: boolean; dry_run?: boolean } | undefined>(undefined);

vi.mock('../api/hooks', () => ({
  useMe: () => ({ data: meRef }),
}));

import DryRunStatusBar from './DryRunStatusBar.vue';

describe('DryRunStatusBar', () => {
  beforeEach(() => {
    meRef.value = { authenticated: true };
  });

  it('renders nothing when dry_run is off', () => {
    const wrapper = mount(DryRunStatusBar);
    expect(wrapper.find('[data-testid="dry-run-banner"]').exists()).toBe(false);
  });

  it('names the test mode when dry_run is on', () => {
    meRef.value = { authenticated: true, dry_run: true };
    const wrapper = mount(DryRunStatusBar);
    const bar = wrapper.get('[data-testid="dry-run-banner"]');
    expect(bar.attributes('text')).toMatch(/test-modus/i);
  });
});
