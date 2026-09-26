/**
 * Escape out of a reply field in the Postvak.
 *
 * The editor's own Escape moves focus to its toolbar rather than closing
 * anything - without that it would be a keyboard trap (WCAG 2.1.2). In a
 * dialog the next Escape closed the dialog; a Postvak composer sits in the
 * page with no dialog behind it, so it has to take that second press itself
 * or the field has no way out at all.
 *
 * Its own file, deliberately: in UnreadMessageList.test.ts this same
 * assertion passes as the first test and fails further down, with the
 * listener demonstrably absent on a freshly rendered row. Something in that
 * file's 50-odd mounts leaks; until that is understood, a clean module keeps
 * this behaviour guarded rather than quietly order-dependent.
 */
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

import type { PostvakRowData } from '../../api/unread';
import type { UnreadPostsResponse } from '../../types/api';

const { useUnreadChannelPosts, useUnreadThreadPosts } = vi.hoisted(() => ({
  useUnreadChannelPosts: vi.fn(),
  useUnreadThreadPosts: vi.fn(),
}));

vi.mock('../../api/unread', () => ({
  DEFAULT_UNREAD_WINDOW: { before: 0, after: 30 },
  MAX_UNREAD_WINDOW: 200,
  useUnreadChannelPosts,
  useUnreadThreadPosts,
  useMarkChannelRead: () => ({ mutateAsync: vi.fn() }),
  useMarkChannelReadAll: () => ({ mutateAsync: vi.fn() }),
  useMarkThreadRead: () => ({ mutateAsync: vi.fn() }),
  useSetThreadFollowing: () => ({ mutateAsync: vi.fn() }),
  useAddPostvakReaction: () => ({ mutate: vi.fn() }),
  useRemovePostvakReaction: () => ({ mutate: vi.fn() }),
}));
vi.mock('../../api/hooks', () => ({
  useAddReaction: () => ({ mutate: vi.fn() }),
  useRemoveReaction: () => ({ mutate: vi.fn() }),
  useAccounts: () => ({ data: ref({ accounts: [{ id: 'a1', base_url: 'https://mm.example/api/v4' }] }) }),
  useSettings: () => ({ data: ref({ open_links_in_desktop_app: false }) }),
}));
vi.mock('./MessagePromoteMenu.vue', () => ({
  default: { name: 'MessagePromoteMenu', template: '<nldd-menu />' },
}));

vi.mock('../composer/ReplyComposer.vue', () => ({
  default: {
    name: 'ReplyComposer',
    props: { target: { type: Object, required: true } },
    // focus() is called on open; without it the component throws into the test.
    methods: { focus() {} },
    template: '<div data-testid="reply-composer">composer</div>',
  },
}));

const UnreadMessageList = (await import('./UnreadMessageList.vue')).default;

function row(): PostvakRowData {
  return {
    channel_id: 'c1',
    channel_type: 'O',
    display_name: 'algemeen',
    team_id: 't1',
    unread_count: 1,
    mention_count: 0,
    muted: false,
    threads: [],
    priority: 'top',
    priority_source: 'default',
    participant_ids: [],
    last_activity_at: 1000,
    accountId: 'a1',
  };
}

function posts(): UnreadPostsResponse {
  return {
    channel_id: 'c1',
    unread_count: 1,
    unread_post_ids: ['p1'],
    messages: [
      {
        post_id: 'p1',
        author_display_name: 'Sam Jansen',
        message: 'hallo',
        posted_at: new Date(1000).toISOString(),
        is_saved: false,
        attachments: [],
        reactions: [],
      },
    ],
    current_user: { user_id: 'u1', display_name: 'Ik' },
  };
}

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  useUnreadChannelPosts.mockReturnValue({
    data: ref(posts()),
    isLoading: ref(false),
    isFetching: ref(false),
    isError: ref(false),
    refetch: vi.fn(async () => ({ isError: false, data: posts() })),
  });
  useUnreadThreadPosts.mockReturnValue(
    ref({ threads: [], isLoading: false, failedCount: 0, refetch: vi.fn(async () => {}) }),
  );
  document.body.replaceChildren();
});

describe('Escape in a Postvak reply field', () => {
  it('closes the composer and does not swallow other keys', async () => {
    const wrapper = mount(UnreadMessageList, {
      props: { row: row() },
      attachTo: document.body,
      global: { plugins: [[VueQueryPlugin, { queryClient: new QueryClient() }]] },
    });
    await flushPromises();

    await wrapper.find('[data-testid="message-action-reply"]').trigger('click');
    await flushPromises();
    const composerRow = wrapper.find('[data-composer-row]');
    expect(composerRow.exists()).toBe(true);

    // A key that is not Escape leaves it open: the handler is scoped to one key.
    composerRow.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    await nextTick();
    expect(wrapper.find('[data-testid="reply-composer"]').exists()).toBe(true);

    composerRow.element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await nextTick();

    expect(wrapper.find('[data-testid="reply-composer"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
