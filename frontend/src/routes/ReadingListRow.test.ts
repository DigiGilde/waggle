import { ref, computed } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import type { Card, MattermostSourceData } from '../types/api';

vi.mock('../api/hooks', () => ({
  useCancelCleanup: vi.fn(),
  usePatchCard: vi.fn(),
  useSettings: vi.fn(),
}));

// Stub child components so we exercise only the avatar logic without a
// QueryClient/API setup.
vi.mock('../components/cards/BubbleMenuButton.vue', () => ({
  default: { name: 'BubbleMenuButton', template: '<div />' },
}));
vi.mock('../components/cards/MmSourceBreadcrumb.vue', () => ({
  default: { name: 'MmSourceBreadcrumb', template: '<div />' },
}));
vi.mock('../components/cards/CardShell.vue', () => ({
  default: { name: 'CardShell', template: '<div><slot /></div>' },
}));

import * as hooks from '../api/hooks';
import ReadingListRow from './ReadingListRow.vue';

function makeSourceData(overrides: Partial<MattermostSourceData> = {}): MattermostSourceData {
  return {
    post_id: 'p1',
    channel_id: 'c1',
    channel_name: 'general',
    team_name: 'team',
    permalink: 'https://mm.example.com/team/pl/p1',
    author_username: 'sam',
    author_display_name: 'Sam Example',
    message: 'hello',
    posted_at: '2026-04-27T00:00:00Z',
    thread_root_id: null,
    ...overrides,
  };
}

function makeCard(sd: MattermostSourceData): Card {
  return {
    id: 'card-1',
    source: 'mattermost',
    source_id: 'p1',
    track: 'reading_list',
    position: 100,
    started_at: null,
    completed_at: null,
    bubble_up_at: null,
    is_bubbled: false,
    viewed_at: null,
    cleanup_status: 'not_applicable',
    cleanup_attempts: 0,
    cleanup_last_error: null,
    cleanup_last_attempt_at: null,
    cleanup_scheduled_at: null,
    source_data: sd,
    notes: '',
    created_at: '2026-04-27T00:00:00Z',
    updated_at: '2026-04-27T00:00:00Z',
  };
}

function mountRow(sd: MattermostSourceData) {
  return mount(ReadingListRow, {
    props: { card: makeCard(sd), onOpen: () => {} },
  });
}

describe('ReadingListRow avatar fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hooks.usePatchCard).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.usePatchCard>);
    vi.mocked(hooks.useCancelCleanup).mockReturnValue({
      mutateAsync: vi.fn(),
    } as unknown as ReturnType<typeof hooks.useCancelCleanup>);
    vi.mocked(hooks.useSettings).mockReturnValue({
      data: computed(() => ({ open_links_in_desktop_app: false })),
    } as unknown as ReturnType<typeof hooks.useSettings>);
  });

  it('renders the <img> when author_id is present and no error yet', () => {
    const wrapper = mountRow(makeSourceData({ author_id: 'u1' }));
    const img = wrapper.find('img');
    expect(img.exists()).toBe(true);
    expect(img.attributes('width')).toBe('20');
    expect(img.attributes('height')).toBe('20');
    // Initials fallback must not render while the img is shown.
    expect(wrapper.text()).not.toContain('SE');
  });

  it('renders the initials span immediately when author_id is absent (seed data)', () => {
    const wrapper = mountRow(makeSourceData({ author_id: undefined }));
    expect(wrapper.find('img').exists()).toBe(false);
    expect(wrapper.text()).toContain('SE');
  });

  it('swaps to the initials span after the img error event (real MM avatar 404)', async () => {
    const wrapper = mountRow(makeSourceData({ author_id: 'u1' }));
    const img = wrapper.find('img');
    expect(img.exists()).toBe(true);

    await img.trigger('error');

    expect(wrapper.find('img').exists()).toBe(false);
    expect(wrapper.text()).toContain('SE');
  });
});
