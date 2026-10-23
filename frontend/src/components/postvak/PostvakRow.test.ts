import { defineComponent } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi } from 'vitest';

import type { PostvakRowData } from '../../api/unread';

// The messages, the seen-tracking and the read-cursor actions live in
// UnreadMessageList and are tested there; this file is about the row header.
vi.mock('./UnreadMessageList.vue', () => ({
  default: defineComponent({
    props: { row: { type: Object, required: true } },
    template: '<div data-testid="message-list" />',
  }),
}));
// Owns the triage mutations, and is tested on its own; here it only has to
// be reachable from the row.
vi.mock('./ChannelPlacementMenu.vue', () => ({
  default: defineComponent({
    props: { row: { type: Object, required: true } },
    template: '<nldd-menu data-testid="placement-menu" />',
  }),
}));

import PostvakRow from './PostvakRow.vue';

function makeRow(overrides: Partial<PostvakRowData> = {}): PostvakRowData {
  return {
    channel_id: 'c1',
    channel_type: 'O',
    display_name: 'algemeen',
    team_id: 't1',
    team_display_name: 'Digitale Overheid',
    unread_count: 3,
    mention_count: 0,
    muted: false,
    threads: [],
    priority: 'feed',
    priority_source: 'default',
    participant_ids: [],
    last_activity_at: 1000,
    accountId: 'a1',
    ...overrides,
  };
}

describe('PostvakRow', () => {
  it('renders a static skeleton with no header button when loading', () => {
    const wrapper = mount(PostvakRow, { props: { skeleton: true, open: false } });

    expect(wrapper.findAll('[data-testid="skeleton"]').length).toBeGreaterThan(0);
    expect(wrapper.find('button').exists()).toBe(false);
  });

  // State belongs in the row's accessible name, not in front of it: a padlock
  // on every private channel and a speaker on every muted one was noise on
  // rows the reader had already decided about.
  it('puts no state icon in front of a private or a muted channel', () => {
    const priv = mount(PostvakRow, { props: { row: makeRow({ channel_type: 'P' }), open: false } });
    expect(priv.find('nldd-icon[icon="lock-closed"]').exists()).toBe(false);

    const muted = mount(PostvakRow, { props: { row: makeRow({ muted: true }), open: false } });
    expect(muted.find('nldd-icon[icon="speaker-slash"]').exists()).toBe(false);
    expect(muted.find('button').attributes('aria-label')).toContain('gedempt');
  });

  it('anchors a channel row on its team logo, whatever the channel type', () => {
    for (const channel_type of ['O', 'P'] as const) {
      const wrapper = mount(PostvakRow, { props: { row: makeRow({ channel_type }), open: false } });
      expect(wrapper.find('nldd-icon[icon="person"]').exists()).toBe(false);
      expect(wrapper.find('nldd-icon[icon="person-2"]').exists()).toBe(false);
      const avatar = wrapper.find('nldd-avatar');
      expect(avatar.attributes('src')).toContain('/api/mm/team-image/t1');
      expect(avatar.attributes('src')).toContain('account_id=a1');
    }
  });

  // The endpoint answers 404 for a team without a logo rather than serving a
  // placeholder, which is the only reason nldd-avatar reaches for these.
  it('carries the team initials, which is what a team without a logo shows', () => {
    const wrapper = mount(PostvakRow, {
      props: { row: makeRow({ team_display_name: 'Digitale Overheid' }), open: false },
    });
    expect(wrapper.find('nldd-avatar').attributes('initials')).toBe('DO');
  });

  it('leaves the slot empty for a channel with no team', () => {
    const wrapper = mount(PostvakRow, {
      props: { row: makeRow({ team_id: null, team_display_name: null }), open: false },
    });
    expect(wrapper.find('nldd-avatar').exists()).toBe(false);
    expect(wrapper.find('nldd-icon[icon="person"]').exists()).toBe(false);
  });

  it('shows a mention badge with icon="at" only when there are mentions', () => {
    const withMentions = mount(PostvakRow, { props: { row: makeRow({ mention_count: 2 }), open: false } });
    const mentionBadge = withMentions.find('nldd-badge[icon="at"]');
    expect(mentionBadge.exists()).toBe(true);
    expect(mentionBadge.attributes('number')).toBe('2');

    const noMentions = mount(PostvakRow, { props: { row: makeRow({ mention_count: 0 }), open: false } });
    expect(noMentions.find('nldd-badge[icon="at"]').exists()).toBe(false);
  });

  it('names the team beside the channel, as text as well as in the slot', () => {
    const wrapper = mount(PostvakRow, { props: { row: makeRow(), open: false } });

    expect(wrapper.text()).toContain('Digitale Overheid');
    const avatar = wrapper.find('nldd-avatar');
    expect(avatar.attributes('src')).toContain('/api/mm/team-image/t1');
    expect(avatar.attributes('initials')).toBe('DO');
  });

  // The server tab or the per-server heading names it now.
  it('never names the server on the row itself', () => {
    const wrapper = mount(PostvakRow, { props: { row: makeRow({ accountId: 'a2' }), open: false } });

    expect(wrapper.find('button').attributes('aria-label')).toBe('algemeen, Digitale Overheid, 3 ongelezen');
  });

  it('shows the other person for a DM and a group icon for a group', () => {
    const dm = mount(PostvakRow, {
      props: {
        row: makeRow({ channel_type: 'D', display_name: 'Noor de Vries', participant_ids: ['u2'] }),
        open: false,
      },
    });
    const avatar = dm.find('nldd-avatar');
    expect(avatar.attributes('src')).toContain('/api/mm/avatar/u2');
    expect(avatar.attributes('src')).toContain('account_id=a1');
    expect(avatar.attributes('initials')).toBe('ND');
    // The face replaces the generic person icon, it does not join it.
    expect(dm.find('nldd-icon[icon="person"]').exists()).toBe(false);

    const group = mount(PostvakRow, {
      props: {
        row: makeRow({ channel_type: 'G', participant_ids: ['u2', 'u3', 'u4', 'u5'] }),
        open: false,
      },
    });
    // One icon, not stacked faces: the name already lists the participants, and
    // two overlapping faces made the slot every row reserves twice as wide.
    expect(group.find('nldd-icon[icon="person-2"]').exists()).toBe(true);
    expect(group.find('nldd-avatar').exists()).toBe(false);
  });

  it('falls back to the type icon when the row names no participants', () => {
    const dm = mount(PostvakRow, {
      props: { row: makeRow({ channel_type: 'D', participant_ids: [] }), open: false },
    });
    expect(dm.find('nldd-icon[icon="person"]').exists()).toBe(true);
    expect(dm.find('nldd-avatar').exists()).toBe(false);
  });

  it('carries a placement menu beside the header, not inside it', () => {
    const wrapper = mount(PostvakRow, { props: { row: makeRow(), open: false } });
    const menu = wrapper.find('[data-testid="row-menu"]');

    expect(menu.exists()).toBe(true);
    expect(menu.attributes('accessible-label')).toContain('algemeen');
    expect(wrapper.find('button').element.contains(menu.element)).toBe(false);
  });

  it('emits toggle when the header is clicked', async () => {
    const wrapper = mount(PostvakRow, { props: { row: makeRow(), open: false } });
    await wrapper.find('button').trigger('click');
    expect(wrapper.emitted('toggle')).toHaveLength(1);
  });

  it('mounts the message list only once expanded, with its own row', () => {
    const shut = mount(PostvakRow, { props: { row: makeRow(), open: false } });
    expect(shut.find('[data-testid="message-list"]').exists()).toBe(false);

    const open = mount(PostvakRow, { props: { row: makeRow(), open: true } });
    expect(open.find('[data-testid="message-list"]').exists()).toBe(true);
  });
});

describe('accessible name', () => {
  // A row is a channel now, threads and all, so the name leads with the
  // channel and the team follows - every team has a Town Square.
  it('leads with the channel and names the team after it', () => {
    const wrapper = mount(PostvakRow, {
      props: { row: makeRow({ display_name: 'Town Square' }), open: false },
    });

    const label = wrapper.find('button').attributes('aria-label') ?? '';
    expect(label.startsWith('Town Square')).toBe(true);
    expect(label).toContain('Digitale Overheid');
  });
});

describe('counts', () => {
  // Mattermost zeroes a muted channel's unread count but keeps its mentions,
  // so an unconditional badge put a bare "0" on the row.
  it('drops the unread badge at zero and keeps the mention badge', () => {
    const wrapper = mount(PostvakRow, {
      props: { row: makeRow({ unread_count: 0, mention_count: 1, muted: true }), open: false },
    });

    expect(wrapper.find('nldd-badge[icon="at"]').exists()).toBe(true);
    expect(wrapper.findAll('nldd-badge').length).toBe(1);
  });

  it('shows the unread badge at one', () => {
    const wrapper = mount(PostvakRow, {
      props: { row: makeRow({ unread_count: 1, mention_count: 0 }), open: false },
    });

    const badges = wrapper.findAll('nldd-badge');
    expect(badges.length).toBe(1);
    expect(badges[0].attributes('number')).toBe('1');
  });
});
