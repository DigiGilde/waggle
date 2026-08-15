import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import type { ChannelCandidate } from '../../../types/api';
import ChannelDropdown from './ChannelDropdown.vue';

function candidate(overrides: Partial<ChannelCandidate> = {}): ChannelCandidate {
  return {
    id: 'ch1',
    display_name: 'Algemeen',
    type: 'O',
    same_team: true,
    team_display_name: '',
    reference: '~algemeen',
    ...overrides,
  };
}

describe('ChannelDropdown', () => {
  it('renders one option per item', () => {
    const items = [
      candidate({ id: 'ch1', display_name: 'Algemeen' }),
      candidate({ id: 'ch2', display_name: 'Random', reference: '~random' }),
    ];
    const w = mount(ChannelDropdown, {
      props: { items, selectedIndex: 0, emptyMessage: 'Geen kanalen gevonden', listboxId: 'list' },
    });

    const options = w.findAll('li[role="option"]');
    expect(options).toHaveLength(2);
  });

  it('marks the selected index via aria-selected', () => {
    const items = [candidate({ id: 'ch1' }), candidate({ id: 'ch2' })];
    const w = mount(ChannelDropdown, {
      props: { items, selectedIndex: 1, emptyMessage: 'Geen kanalen gevonden', listboxId: 'list' },
    });

    const options = w.findAll('li[role="option"]');
    expect(options[0].attributes('aria-selected')).toBe('false');
    expect(options[1].attributes('aria-selected')).toBe('true');
  });

  it('emits pick with the clicked item', async () => {
    const items = [candidate({ id: 'ch1' }), candidate({ id: 'ch2' })];
    const w = mount(ChannelDropdown, {
      props: { items, selectedIndex: 0, emptyMessage: 'Geen kanalen gevonden', listboxId: 'list' },
    });

    await w.findAll('li[role="option"]')[1].trigger('mousedown');

    expect(w.emitted('pick')).toEqual([[items[1]]]);
  });

  it('shows the slug with a leading ~', () => {
    const items = [candidate({ display_name: 'DevOps', reference: '~devops' })];
    const w = mount(ChannelDropdown, {
      props: { items, selectedIndex: 0, emptyMessage: 'Geen kanalen gevonden', listboxId: 'list' },
    });

    expect(w.text()).toContain('DevOps');
    expect(w.text()).toContain('~devops');
  });

  it('shows the lock icon for a private channel and the globe for a public one', () => {
    const items = [candidate({ id: 'priv', type: 'P' }), candidate({ id: 'pub', type: 'O' })];
    const w = mount(ChannelDropdown, {
      props: { items, selectedIndex: 0, emptyMessage: 'Geen kanalen gevonden', listboxId: 'list' },
    });

    // The name reads back as an attribute only because test-setup stubs
    // nldd-icon as a bare HTMLElement; the real element gets a property.
    // channel-autocomplete.spec asserts the browser side.
    const icons = w.findAll('nldd-icon');
    expect(icons[0].attributes('name')).toBe('lock-closed');
    expect(icons[1].attributes('name')).toBe('globe');
  });

  it('names the team instead of the slug for a channel in another team', () => {
    const items = [
      candidate({
        display_name: 'Random',
        same_team: false,
        team_display_name: 'Team Twee',
        reference: 'https://mm.example.com/team-twee/channels/random',
      }),
    ];
    const w = mount(ChannelDropdown, {
      props: { items, selectedIndex: 0, emptyMessage: 'Geen kanalen gevonden', listboxId: 'list' },
    });

    expect(w.text()).toContain('Random');
    expect(w.text()).toContain('Team Twee');
    // ~random would resolve against the reader's own team.
    expect(w.text()).not.toContain('~random');
  });

  it('marks only the other-team row with the link icon', () => {
    const items = [
      candidate({ id: 'here', same_team: true }),
      candidate({
        id: 'there',
        same_team: false,
        team_display_name: 'Team Twee',
        reference: 'https://mm.example.com/team-twee/channels/algemeen',
      }),
    ];
    const w = mount(ChannelDropdown, {
      props: { items, selectedIndex: 0, emptyMessage: 'Geen kanalen gevonden', listboxId: 'list' },
    });

    const rows = w.findAll('li[role="option"]');
    expect(rows[0].findAll('nldd-icon[name="link"]')).toHaveLength(0);
    const link = rows[1].findAll('nldd-icon[name="link"]');
    expect(link).toHaveLength(1);
    expect(link[0].attributes('size')).toBe('16');
  });

  it('shows the empty message it was given when there are no items', () => {
    const w = mount(ChannelDropdown, {
      props: { items: [], selectedIndex: 0, emptyMessage: 'Kies eerst een kanaal bij Aan', listboxId: 'list' },
    });
    expect(w.text()).toContain('Kies eerst een kanaal bij Aan');
  });

  it('shows no empty message while there are items', () => {
    const w = mount(ChannelDropdown, {
      props: { items: [candidate()], selectedIndex: 0, emptyMessage: 'Geen kanalen gevonden', listboxId: 'list' },
    });
    expect(w.text()).not.toContain('Geen kanalen gevonden');
  });
});
