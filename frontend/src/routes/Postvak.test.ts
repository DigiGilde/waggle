import { ref } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi } from 'vitest';

import type { PostvakRowData } from '../api/unread';

vi.mock('../components/topnav/TopNav.vue', () => ({
  default: { name: 'TopNav', props: ['showSearch'], template: '<div />' },
}));

vi.mock('../components/ReleaseNotesBanner.vue', () => ({
  default: { name: 'ReleaseNotesBanner', template: '<div />' },
}));

vi.mock('../components/MmStatusBanner.vue', () => ({
  default: { name: 'MmStatusBanner', template: '<div />' },
}));
vi.mock('../components/SendProblemsBanner.vue', () => ({
  default: { name: 'SendProblemsBanner', template: '<div />' },
}));

vi.mock('../components/postvak/UnreadListView.vue', () => ({
  default: {
    name: 'UnreadListView',
    props: ['unread', 'rows', 'emptyText', 'emptySupportingText', 'accessibleLabel', 'rowHintActive', 'doneHintActive'],
    emits: ['rowHintClose', 'doneHintClose'],
    template: '<div />',
  },
}));

// The tour is off (useHint.active=false) for these tests - they cover the
// row filtering and heading, not the first-run tour itself.
vi.mock('../composables/useHint', () => ({
  useHint: vi.fn(() => ({ active: ref(false), dismiss: vi.fn() })),
}));

vi.mock('../api/hooks', () => ({
  useMe: vi.fn(() => ({ isPending: ref(false) })),
  useAccounts: vi.fn(() => ({ isPending: ref(false) })),
}));

const { useUnread } = vi.hoisted(() => ({ useUnread: vi.fn() }));
vi.mock('../api/unread', async () => {
  const actual = await vi.importActual<typeof import('../api/unread')>('../api/unread');
  return { ...actual, useUnread };
});

import Postvak from './Postvak.vue';
import UnreadListView from '../components/postvak/UnreadListView.vue';

function makeRow(overrides: Partial<PostvakRowData> = {}): PostvakRowData {
  return {
    channel_id: 'c1',
    channel_type: 'O',
    display_name: 'algemeen',
    team_id: 't1',
    unread_count: 3,
    mention_count: 0,
    muted: false,
    priority: 'top',
    priority_source: 'default',
    threads: [],
    participant_ids: [],
    last_activity_at: 1000,
    accountId: 'a1',
    ...overrides,
  };
}

describe('Postvak', () => {
  it('shows the Postvak heading', () => {
    useUnread.mockReturnValue(ref({
      rows: [], hasNoAccount: false, isLoading: false, isAllFailed: false, accountErrors: [], refetch: vi.fn(),
    }));
    const wrapper = mount(Postvak);
    expect(wrapper.find('h1').text()).toBe('Postvak');
  });

  it('passes only the top-priority (Aandacht) rows and its own empty text', () => {
    useUnread.mockReturnValue(ref({
      rows: [makeRow({ channel_id: 'a', priority: 'top' }), makeRow({ channel_id: 'b', priority: 'feed' })],
      hasNoAccount: false,
      isLoading: false,
      isAllFailed: false,
      accountErrors: [],
      refetch: vi.fn(),
    }));
    const wrapper = mount(Postvak);

    const view = wrapper.findComponent(UnreadListView);
    expect(view.props('rows').map((r: PostvakRowData) => r.channel_id)).toEqual(['a']);
    expect(view.props('emptyText')).toBe('Alles gelezen');
    expect(view.props('emptySupportingText')).toBe('Hier is niks te doen.');
    expect(view.props('accessibleLabel')).toBe('Postvak');
  });
});
