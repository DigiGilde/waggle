import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import OverzichtShell from './OverzichtShell.vue';

const base = {
  title: 'Concepten',
  emptyIcon: 'file-text',
  emptyText: 'Je hebt geen openstaande concepten.',
};

describe('OverzichtShell', () => {
  it('renders the rows slot when loaded with content', () => {
    const wrapper = mount(OverzichtShell, {
      props: { ...base, loading: false, empty: false },
      slots: { default: '<p>rij</p>' },
    });
    expect(wrapper.text()).toContain('rij');
  });

  it('shows the empty state when the query succeeded with nothing', () => {
    const wrapper = mount(OverzichtShell, {
      props: { ...base, loading: false, empty: true },
    });
    expect(wrapper.text()).toContain('Je hebt geen openstaande concepten.');
  });

  it('shows an error banner - NOT the reassuring empty state - when the query failed', () => {
    // A failed drafts query yields zero rows; without the error prop that would
    // render as "je hebt niets openstaan" and hide that anything went wrong.
    const wrapper = mount(OverzichtShell, {
      props: { ...base, loading: false, error: true, empty: true },
    });
    const banner = wrapper.find('nldd-banner');
    expect(banner.exists()).toBe(true);
    expect(banner.attributes('variant')).toBe('critical');
    expect(banner.attributes('text')).toContain('Laden is niet gelukt');
    expect(wrapper.text()).not.toContain('Je hebt geen openstaande concepten.');
  });
});
