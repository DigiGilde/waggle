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

  it('leaves the title out where the page has one of its own', () => {
    const wrapper = mount(OverzichtShell, { props: { ...base, title: undefined, loading: false, empty: false } });
    expect(wrapper.find('h1').exists()).toBe(false);
  });

  it('makes the rows a region described by the Enter hint when they open on Enter', () => {
    const plain = mount(OverzichtShell, { props: { ...base, loading: false, empty: false } });
    expect(plain.find('nldd-container nldd-container').attributes('role')).toBeUndefined();

    const cards = mount(OverzichtShell, {
      props: { ...base, loading: false, empty: false, cardsOpenOnEnter: true },
    });
    const list = cards.find('nldd-container nldd-container');
    expect(list.attributes('role')).toBe('region');
    expect(list.attributes('aria-label')).toBe('Concepten');
    expect(list.attributes('aria-describedby')).toBe('card-open-hint');
  });

  it('shows the empty state when the query succeeded with nothing', () => {
    const wrapper = mount(OverzichtShell, {
      props: { ...base, loading: false, empty: true },
    });
    const dialog = wrapper.find('nldd-inline-dialog');
    expect(dialog.attributes('text')).toBe('Je hebt geen openstaande concepten.');
    expect(dialog.attributes('icon')).toBe('file-text');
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
    expect(wrapper.find('nldd-inline-dialog').exists()).toBe(false);
  });
});
