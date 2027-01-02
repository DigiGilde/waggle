import { computed, nextTick, ref, toValue, type MaybeRefOrGetter } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChannelHeader, ThreadMessage, ThreadPostsResponse } from '../../types/api';

const {
  useUnreadThreadPosts,
  setFollowing,
  addReaction,
  removeReaction,
  useResolvedMentions,
  holdPosition,
  invalidateQueries,
} = vi.hoisted(() => ({
  useUnreadThreadPosts: vi.fn(),
  setFollowing: vi.fn(),
  addReaction: vi.fn(),
  removeReaction: vi.fn(),
  useResolvedMentions: vi.fn(),
  holdPosition: vi.fn(),
  invalidateQueries: vi.fn(),
}));

vi.mock('@tanstack/vue-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/vue-query')>()),
  useQueryClient: () => ({ invalidateQueries }),
}));
vi.mock('../../api/unread', () => ({
  unreadQk: { threadPosts: (accountId: string, threadId: string) => ['thread', accountId, threadId] },
  useUnreadThreadPosts,
  useSetThreadFollowing: () => ({ mutateAsync: setFollowing }),
  useAddPostvakReaction: () => ({ mutate: addReaction }),
  useRemovePostvakReaction: () => ({ mutate: removeReaction }),
}));
vi.mock('../../api/hooks', () => ({
  useAddReaction: () => ({ mutate: vi.fn() }),
  useRemoveReaction: () => ({ mutate: vi.fn() }),
  useAccounts: () => ({
    data: ref({ accounts: [{ id: 'a1', base_url: 'https://mm.example/api/v4' }] }),
  }),
  useSettings: () => ({ data: ref({ open_links_in_desktop_app: false }) }),
}));
vi.mock('../../api/mentions', () => ({ useResolvedMentions }));
vi.mock('../../lib/scrollport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/scrollport')>()),
  holdPosition,
}));
// Tested on its own. Here it shows which link a message hands it.
vi.mock('../postvak/MessagePromoteMenu.vue', () => ({
  default: {
    name: 'MessagePromoteMenu',
    props: { permalink: { type: String, default: null } },
    template: '<nldd-menu data-testid="promote-menu" :data-permalink="permalink" />',
  },
}));
vi.mock('../composer/EmojiPicker.vue', () => ({
  default: { name: 'EmojiPicker', template: '<div data-testid="emoji-picker" />' },
}));
// The shared composer needs a query client and the editor custom element;
// what this file tests is which message it is mounted under, and with which
// target.
vi.mock('../composer/ReplyComposer.vue', () => ({
  default: {
    name: 'ReplyComposer',
    props: { target: { type: Object, required: true } },
    emits: ['sent'],
    methods: {
      focus() {},
      hasContent() {
        return false;
      },
    },
    template:
      '<div data-testid="reply-composer">{{ target.accessibleLabel }}<button data-testid="send-reply" @click="$emit(\'sent\')" /></div>',
  },
}));
// The thread id a target is built with lives in its closure, so the call is
// what a test can see.
vi.mock('../composer/replyTarget', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../composer/replyTarget')>();
  return { ...actual, postReplyTarget: vi.fn(actual.postReplyTarget) };
});
vi.mock('../../lib/statusNotification', () => ({
  showStatusNotification: vi.fn(),
  STATUS_UNDO_WINDOW_MS: 5_000,
}));
vi.mock('../notifications', () => ({
  notificationBus: { add: vi.fn() },
  NOTIFICATION_DURATION_MS: 5000,
}));

import { _resetMentionCache } from '../../lib/mentionCache';
import { postReplyTarget } from '../composer/replyTarget';
import { notificationBus } from '../notifications';


import ChannelMessages from './ChannelMessages.vue';

const NOW = Date.parse('2026-12-01T12:00:00Z');

function message(id: string, minutesAgo: number, extra: Partial<ThreadMessage> = {}): ThreadMessage {
  return {
    post_id: id,
    message: `bericht ${id}`,
    author_id: `u-${id}`,
    author_username: 'sam',
    author_display_name: 'Sam Jansen',
    author_avatar_version: 0,
    posted_at: new Date(NOW - minutesAgo * 60_000).toISOString(),
    is_root: false,
    is_saved: false,
    attachments: [],
    reactions: [],
    reply_count: 0,
    ...extra,
  };
}

const CHANNEL: ChannelHeader = {
  channel_id: 'c1',
  channel_type: 'O',
  display_name: 'Algemeen',
  participant_ids: [],
  team_id: 't1',
  team_display_name: 'Rijk',
  team_name: 'rijk',
  archived: false,
};

const CURRENT_USER = { user_id: 'me', username: 'me', display_name: 'Ik', avatar_version: 0, mine: true };

/** What Mattermost holds per thread. The mock hands over the ones asked for. */
const threadStore = ref<ThreadPostsResponse[]>([]);
const pendingThreads = ref<string[]>([]);
const failedThreads = ref<string[]>([]);
const refetchThreads = vi.fn(async () => {});
let askedThreadIds: () => string[] = () => [];

function thread(rootId: string, replies: ThreadMessage[]): ThreadPostsResponse {
  return {
    thread_id: rootId,
    channel_id: 'c1',
    unread_post_ids: [],
    messages: [message(rootId, 90, { is_root: true }), ...replies],
    current_user: CURRENT_USER,
  };
}

function mountList(props: Partial<InstanceType<typeof ChannelMessages>['$props']> = {}) {
  return mount(ChannelMessages, {
    props: {
      accountId: 'a1',
      channel: CHANNEL,
      messages: [message('p1', 40), message('p2', 30), message('p3', 20)],
      hasUnread: false,
      collapsedThreads: true,
      currentUser: CURRENT_USER,
      hasEarlier: false,
      loadingEarlier: false,
      earlierFailed: false,
      ...props,
    },
    attachTo: document.body,
  });
}

function postIds(wrapper: ReturnType<typeof mountList>): string[] {
  return wrapper.findAll('li[data-post-id]').map((li) => li.attributes('data-post-id')!);
}

const scrollIntoView = vi.fn();
const observers = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  threadStore.value = [];
  pendingThreads.value = [];
  failedThreads.value = [];
  refetchThreads.mockClear();
  useUnreadThreadPosts.mockReset();
  useUnreadThreadPosts.mockImplementation(
    (_account: unknown, _channel: unknown, ids: MaybeRefOrGetter<string[]>) => {
      askedThreadIds = () => toValue(ids);
      return computed(() => ({
        threads: threadStore.value.filter((t) => toValue(ids).includes(t.thread_id)),
        isLoading: false,
        failedCount: 0,
        pendingIds: new Set(pendingThreads.value),
        failedIds: new Set(failedThreads.value),
        refetch: refetchThreads,
      }));
    },
  );
  setFollowing.mockReset();
  vi.mocked(notificationBus.add).mockReset();
  vi.mocked(postReplyTarget).mockClear();
  holdPosition.mockReset();
  holdPosition.mockReturnValue(vi.fn());
  invalidateQueries.mockReset();
  _resetMentionCache();
  useResolvedMentions.mockReset();
  useResolvedMentions.mockReturnValue({ data: ref({}) });
  scrollIntoView.mockReset();
  Element.prototype.scrollIntoView = scrollIntoView;
  // One frame is enough: the re-asserts over the next frames are the browser's.
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  observers.mockReset();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor() {
        observers();
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('ChannelMessages', () => {
  it('draws the messages oldest first, under the name of the channel', () => {
    const wrapper = mountList();
    expect(postIds(wrapper)).toEqual(['p1', 'p2', 'p3']);
    expect(wrapper.find('ul').attributes('aria-label')).toBe('Berichten in Algemeen');
    expect(wrapper.find('li[data-post-id="p1"]').text()).toContain('Sam Jansen');
  });

  // What "kijken verandert niets" comes down to in this component: no message
  // is marked unread, none is a seen-tracked stop, and nothing watches which
  // messages reach the viewport.
  it('tracks no message as seen and marks none unread', () => {
    const wrapper = mountList();
    for (const li of wrapper.findAll('li[data-post-id]')) {
      expect(li.attributes('data-unread')).toBeUndefined();
      expect(li.attributes('data-nav-id')).toBeUndefined();
    }
    expect(observers).not.toHaveBeenCalled();
  });

  it('hands every message its Mattermost link, built from the server and the team', () => {
    const wrapper = mountList();
    expect(
      wrapper.find('li[data-post-id="p2"] [data-testid="promote-menu"]').attributes('data-permalink'),
    ).toBe('https://mm.example/rijk/pl/p2');
  });

  // Read back far enough, "8 maanden geleden" names every message of that month.
  it('names the actions of two old messages from one person apart', () => {
    const months = 8 * 30 * 24 * 60;
    const wrapper = mountList({ messages: [message('p1', months + 120), message('p2', months)] });
    const labels = wrapper
      .findAll('[data-testid="message-action-more"]')
      .map((button) => button.attributes('accessible-label'));

    expect(labels).toHaveLength(2);
    expect(labels[0]).toMatch(/^Meer acties voor het bericht van Sam Jansen, \d/);
    expect(labels[0]).not.toBe(labels[1]);
  });

  describe('an empty channel', () => {
    it('says nothing has been written yet', () => {
      const wrapper = mountList({ messages: [] });
      const dialog = wrapper.find('nldd-inline-dialog');
      expect(dialog.attributes('text')).toBe('Nog geen berichten');
      expect(dialog.attributes('supporting-text')).toBe('In dit kanaal is nog niets geschreven.');
      expect(wrapper.find('[data-testid="channel-start"]').exists()).toBe(false);
      expect(wrapper.find('ul').exists()).toBe(false);
    });

    it('calls a direct message a conversation', () => {
      const wrapper = mountList({ messages: [], channel: { ...CHANNEL, channel_type: 'D' } });
      expect(wrapper.find('nldd-inline-dialog').attributes('supporting-text')).toBe(
        'In dit gesprek is nog niets geschreven.',
      );
    });
  });

  describe('older messages', () => {
    it('offers them while the channel goes back further, and asks on a click', async () => {
      const wrapper = mountList({ hasEarlier: true });
      const button = wrapper.find('[data-testid="earlier-messages"]');
      expect(button.attributes('text')).toBe('Toon eerdere berichten');
      expect(wrapper.find('[data-testid="channel-start"]').exists()).toBe(false);

      await button.trigger('click');
      expect(wrapper.emitted('loadEarlier')).toHaveLength(1);
    });

    // Measured when the page arrives, not at the click: the reader may have
    // scrolled on while it loaded, and that is the position to keep.
    it('holds the reader at the message that was first while the page lands above it', async () => {
      const restore = vi.fn();
      let drawnAtMeasure: string[] = [];
      holdPosition.mockImplementation(() => {
        drawnAtMeasure = [...document.querySelectorAll('li[data-post-id]')].map(
          (li) => li.getAttribute('data-post-id')!,
        );
        return restore;
      });
      const wrapper = mountList({ hasEarlier: true });

      await wrapper.find('[data-testid="earlier-messages"]').trigger('click');
      await wrapper.setProps({ loadingEarlier: true });
      expect(holdPosition).not.toHaveBeenCalled();

      await wrapper.setProps({
        messages: [message('p0', 50), message('p1', 40), message('p2', 30), message('p3', 20)],
        loadingEarlier: false,
      });
      expect(holdPosition).toHaveBeenCalledTimes(1);
      expect(drawnAtMeasure).toEqual(['p1', 'p2', 'p3']);
      await flushPromises();
      expect(restore).toHaveBeenCalledTimes(1);
      // Still the same message, wherever it sits in the list now.
      const find = holdPosition.mock.calls[0]![0] as () => Element | null;
      expect(find()?.getAttribute('data-post-id')).toBe('p1');
    });

    it('measures nothing when a newer message arrives', async () => {
      const wrapper = mountList();
      await wrapper.setProps({
        messages: [message('p1', 40), message('p2', 30), message('p3', 20), message('p4', 10)],
      });
      expect(holdPosition).not.toHaveBeenCalled();
    });

    it('moves focus from the button to the start of the channel when the last page lands', async () => {
      const wrapper = mountList({ hasEarlier: true });
      const button = wrapper.find('[data-testid="earlier-messages"]').element as HTMLElement;
      button.tabIndex = 0;
      button.focus();
      expect(document.activeElement).toBe(button);

      await wrapper.setProps({ messages: [message('p0', 50), message('p1', 40)], hasEarlier: false });
      await flushPromises();
      expect(document.activeElement).toBe(wrapper.find('[data-testid="channel-start"]').element);
    });

    it('leaves focus alone when it was somewhere else', async () => {
      const wrapper = mountList({ hasEarlier: true });
      await wrapper.setProps({ messages: [message('p0', 50), message('p1', 40)], hasEarlier: false });
      await flushPromises();
      expect(document.activeElement).toBe(document.body);
    });

    it('says a page is on its way and takes no second click meanwhile', async () => {
      const wrapper = mountList({ hasEarlier: true, loadingEarlier: true });
      const button = wrapper.find('[data-testid="earlier-messages"]');
      expect(button.attributes('text')).toBe('Eerdere berichten laden...');
      await button.trigger('click');
      expect(wrapper.emitted('loadEarlier')).toBeUndefined();
    });

    it('says so when a page will not load, and keeps the button for another try', () => {
      const wrapper = mountList({ hasEarlier: true, earlierFailed: true });
      expect(wrapper.find('[role="alert"]').text()).toBe('Eerdere berichten laden is mislukt.');
      expect(wrapper.find('[data-testid="earlier-messages"]').exists()).toBe(true);
    });

    it('marks where the channel starts once there is nothing before it', () => {
      const wrapper = mountList();
      expect(wrapper.find('[data-testid="earlier-messages"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="channel-start"]').text()).toBe('Hier begint het kanaal.');
    });

    it('calls the start of a group conversation that', () => {
      const wrapper = mountList({ channel: { ...CHANNEL, channel_type: 'G' } });
      expect(wrapper.find('[data-testid="channel-start"]').text()).toBe('Hier begint het gesprek.');
    });
  });

  describe('the newest message', () => {
    function pageAt(scrollTop: number): void {
      for (const [name, value] of Object.entries({ scrollTop, clientHeight: 800, scrollHeight: 3000 })) {
        Object.defineProperty(document.documentElement, name, { configurable: true, value });
      }
    }

    it('is where a channel opens', () => {
      mountList();
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'end' });
    });

    it('is followed when one arrives while the reader is at the end', async () => {
      pageAt(2200);
      const wrapper = mountList();
      scrollIntoView.mockClear();

      await wrapper.setProps({
        messages: [message('p1', 40), message('p2', 30), message('p3', 20), message('p4', 1)],
      });
      await flushPromises();
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'end' });
    });

    it('leaves someone reading back where they are', async () => {
      pageAt(400);
      const wrapper = mountList();
      scrollIntoView.mockClear();

      await wrapper.setProps({
        messages: [message('p1', 40), message('p2', 30), message('p3', 20), message('p4', 1)],
      });
      await flushPromises();
      expect(scrollIntoView).not.toHaveBeenCalled();
    });

    it('stays in view when the button for what is unread appears under it', async () => {
      pageAt(2200);
      const wrapper = mountList();
      scrollIntoView.mockClear();

      await wrapper.setProps({ hasUnread: true });
      await flushPromises();
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      await wrapper.setProps({ hasUnread: false });
      await flushPromises();
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    });

    it('does not jump when an older page lands', async () => {
      pageAt(2200);
      const wrapper = mountList({ hasEarlier: true });
      scrollIntoView.mockClear();

      await wrapper.setProps({
        messages: [message('p0', 50), message('p1', 40), message('p2', 30), message('p3', 20)],
      });
      await flushPromises();
      expect(scrollIntoView).not.toHaveBeenCalled();
    });
  });

  describe('a thread', () => {
    const withThread = () => [
      message('p1', 40),
      message('p2', 30, { reply_count: 5, last_reply_at: new Date(NOW - 5 * 60_000).toISOString() }),
      message('p3', 20),
    ];
    const replies = () => [1, 2, 3, 4, 5].map((n) => message(`r${n}`, 29 - n, { root_id: 'p2' }));
    const toggle = (wrapper: ReturnType<typeof mountList>) =>
      wrapper.find('li[data-thread-id="p2"] [data-testid="thread-footer-toggle"]');

    it('is folded under its own message, with the count and nothing fetched', () => {
      threadStore.value = [thread('p2', replies())];
      const wrapper = mountList({ messages: withThread() });

      expect(wrapper.findAll('[data-testid="thread-footer"]')).toHaveLength(1);
      expect(toggle(wrapper).attributes('text')).toBe('Toon 5 antwoorden');
      expect(toggle(wrapper).attributes('expanded')).toBeUndefined();
      expect(wrapper.find('[data-testid="thread-footer-new"]').exists()).toBe(false);
      expect(askedThreadIds()).toEqual([]);
      expect(postIds(wrapper)).toEqual(['p1', 'p2', 'p3']);
    });

    // A Postvak row shows the last three read replies. Here the reader came for
    // the history, so an opened thread is the whole thread.
    it('shows every reply once opened, and folds again', async () => {
      threadStore.value = [thread('p2', replies())];
      const wrapper = mountList({ messages: withThread() });

      await toggle(wrapper).trigger('click');
      expect(askedThreadIds()).toEqual(['p2']);
      expect(postIds(wrapper)).toEqual(['p1', 'p2', 'r1', 'r2', 'r3', 'r4', 'r5', 'p3']);
      expect(wrapper.findAll('li[data-indented="true"]')).toHaveLength(5);
      expect(wrapper.find('[data-testid="earlier-replies"]').exists()).toBe(false);
      expect(wrapper.find('li[data-thread-id="p2"] nldd-box').attributes('aria-label')).toBe(
        'Antwoorden op het bericht van Sam Jansen',
      );

      await toggle(wrapper).trigger('click');
      expect(postIds(wrapper)).toEqual(['p1', 'p2', 'p3']);
    });

    // A folded thread is not fetched again, so what it held when it was open
    // goes stale. The message's own count is the newer one then.
    it('counts the replies that arrived after it was folded again', async () => {
      threadStore.value = [thread('p2', [message('r1', 28, { root_id: 'p2' })])];
      const withCount = (count: number) => [
        message('p1', 40),
        message('p2', 30, { reply_count: count, last_reply_at: new Date(NOW).toISOString() }),
        message('p3', 20),
      ];
      const wrapper = mountList({ messages: withCount(1) });
      await toggle(wrapper).trigger('click');
      await toggle(wrapper).trigger('click');
      expect(toggle(wrapper).attributes('text')).toBe('Toon 1 antwoord');

      await wrapper.setProps({ messages: withCount(4) });
      expect(toggle(wrapper).attributes('text')).toBe('Toon 4 antwoorden');
    });

    // The poll brings the root's new count and time, not the reply itself.
    it('fetches an open thread again when its message says there is more', async () => {
      threadStore.value = [thread('p2', replies())];
      const wrapper = mountList({ messages: withThread() });
      const grown = () => [
        message('p1', 40),
        message('p2', 30, { reply_count: 6, last_reply_at: new Date(NOW).toISOString() }),
        message('p3', 20),
      ];

      await wrapper.setProps({ messages: grown() });
      expect(invalidateQueries).not.toHaveBeenCalled();

      await wrapper.setProps({ messages: withThread() });
      await toggle(wrapper).trigger('click');
      expect(invalidateQueries).not.toHaveBeenCalled();

      await wrapper.setProps({ messages: withThread() });
      expect(invalidateQueries).not.toHaveBeenCalled();

      await wrapper.setProps({ messages: grown() });
      expect(invalidateQueries).toHaveBeenCalledTimes(1);
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['thread', 'a1', 'p2'] });
    });

    it('says its replies are loading, and offers another try when they will not', async () => {
      const wrapper = mountList({ messages: withThread() });
      pendingThreads.value = ['p2'];
      await toggle(wrapper).trigger('click');
      expect(toggle(wrapper).attributes('text')).toBe('Antwoorden laden...');

      pendingThreads.value = [];
      failedThreads.value = ['p2'];
      await nextTick();
      expect(toggle(wrapper).attributes('text')).toBe('Opnieuw proberen');
      await toggle(wrapper).trigger('click');
      expect(refetchThreads).toHaveBeenCalledTimes(1);
      expect(askedThreadIds()).toEqual(['p2']);
    });

    it('has no footer without Collapsed Reply Threads: the replies are channel messages then', () => {
      const wrapper = mountList({
        collapsedThreads: false,
        messages: [...withThread(), message('r1', 10, { root_id: 'p2' })],
      });
      expect(wrapper.find('[data-testid="thread-footer"]').exists()).toBe(false);
      expect(postIds(wrapper)).toEqual(['p1', 'p2', 'p3', 'r1']);
      expect(askedThreadIds()).toEqual([]);
    });

    it('follows and unfollows through Mattermost, showing the choice at once', async () => {
      let settle!: () => void;
      setFollowing.mockReturnValue(new Promise<void>((resolve) => (settle = resolve)));
      const wrapper = mountList({ messages: withThread() });
      const follow = () => wrapper.find('[data-testid="thread-footer-follow"]');
      expect(follow().attributes('selected')).toBeUndefined();

      await follow().trigger('change');
      expect(setFollowing).toHaveBeenCalledWith({
        accountId: 'a1',
        channelId: 'c1',
        threadId: 'p2',
        following: true,
      });
      expect(follow().attributes('selected')).toBe('true');
      // Following is not opening: that is the button beside it.
      expect(toggle(wrapper).attributes('expanded')).toBeUndefined();

      // One request at a time.
      await follow().trigger('change');
      expect(setFollowing).toHaveBeenCalledTimes(1);

      settle();
      await flushPromises();
      expect(follow().attributes('selected')).toBe('true');
      await follow().trigger('change');
      expect(setFollowing).toHaveBeenLastCalledWith(expect.objectContaining({ following: false }));
    });

    it('takes the choice back and says so when Mattermost refuses it', async () => {
      setFollowing.mockRejectedValue(new Error('nee'));
      const wrapper = mountList({ messages: withThread() });

      await wrapper.find('[data-testid="thread-footer-follow"]').trigger('change');
      await flushPromises();

      expect(wrapper.find('[data-testid="thread-footer-follow"]').attributes('selected')).toBeUndefined();
      expect(notificationBus.add).toHaveBeenCalledWith({ message: 'Antwoorden volgen is mislukt.' });
    });

    it('names the failure of an unfollow as one', async () => {
      setFollowing.mockRejectedValue(new Error('nee'));
      const wrapper = mountList({
        messages: [message('p2', 30, { reply_count: 2, is_following: true })],
      });

      await wrapper.find('[data-testid="thread-footer-follow"]').trigger('change');
      await flushPromises();

      expect(setFollowing).toHaveBeenCalledWith(expect.objectContaining({ following: false }));
      expect(notificationBus.add).toHaveBeenCalledWith({ message: 'Stoppen met volgen is mislukt.' });
    });
  });

  describe('answering', () => {
    const reply = (wrapper: ReturnType<typeof mountList>, postId: string) =>
      wrapper.find(`li[data-post-id="${postId}"] [data-testid="message-action-reply"]`);

    it('opens one composer under the message, in that message\'s own thread', async () => {
      const wrapper = mountList();
      await reply(wrapper, 'p2').trigger('click');

      const composers = wrapper.findAll('[data-testid="reply-composer"]');
      expect(composers).toHaveLength(1);
      expect(composers[0]!.text()).toBe('Antwoord aan Sam Jansen');
      expect(wrapper.find('li[data-post-id="p2"]').element.nextElementSibling?.contains(composers[0]!.element)).toBe(true);
      expect(postReplyTarget).toHaveBeenLastCalledWith({
        accountId: 'a1',
        channelId: 'c1',
        postId: 'p2',
        authorName: 'Sam Jansen',
        channelTarget: { kind: 'channel', name: 'Algemeen' },
        threadId: 'p2',
        threadOnly: false,
        draft: {
          rootId: 'p2',
          channelType: 'O',
          channelDisplayName: 'Algemeen',
          teamDisplayName: 'Rijk',
        },
      });
    });

    // The poll turns a message into a thread at its first reply. Its row is
    // patched, not built again, or the reply being written would go with it.
    it('keeps the composer when someone else answers the message first', async () => {
      const wrapper = mountList();
      await reply(wrapper, 'p2').trigger('click');
      const composer = wrapper.find('[data-testid="reply-composer"]').element;
      const row = wrapper.find('li[data-post-id="p2"]').element;

      await wrapper.setProps({
        messages: [
          message('p1', 40),
          message('p2', 30, { reply_count: 1, last_reply_at: new Date(NOW).toISOString() }),
          message('p3', 20),
        ],
      });

      expect(wrapper.find('li[data-thread-id="p2"] [data-testid="thread-footer"]').exists()).toBe(true);
      expect(wrapper.find('[data-testid="reply-composer"]').element).toBe(composer);
      expect(composer.isConnected).toBe(true);
      expect(wrapper.find('li[data-post-id="p2"]').element).toBe(row);
    });

    it('moves the composer to the message asked last, and closes on a second press', async () => {
      const wrapper = mountList();
      await reply(wrapper, 'p1').trigger('click');
      await reply(wrapper, 'p3').trigger('click');
      expect(wrapper.findAll('[data-testid="reply-composer"]')).toHaveLength(1);
      expect(
        wrapper.find('li[data-post-id="p3"]').element.nextElementSibling?.querySelector('[data-testid="reply-composer"]'),
      ).not.toBeNull();

      await reply(wrapper, 'p3').trigger('click');
      expect(wrapper.find('[data-testid="reply-composer"]').exists()).toBe(false);
    });

    it('closes once the reply is sent', async () => {
      const wrapper = mountList();
      await reply(wrapper, 'p2').trigger('click');
      await wrapper.find('[data-testid="send-reply"]').trigger('click');
      expect(wrapper.find('[data-testid="reply-composer"]').exists()).toBe(false);
    });

    // Without this the reply is sent into a fold: nothing on this page is
    // unread, so nothing else would open the thread.
    it('opens the thread it answers in', async () => {
      threadStore.value = [thread('p2', [message('r1', 25, { root_id: 'p2' })])];
      const wrapper = mountList({
        messages: [message('p1', 40), message('p2', 30, { reply_count: 1 }), message('p3', 20)],
      });
      expect(postIds(wrapper)).toEqual(['p1', 'p2', 'p3']);

      await reply(wrapper, 'p2').trigger('click');
      expect(askedThreadIds()).toEqual(['p2']);
      expect(postIds(wrapper)).toEqual(['p1', 'p2', 'r1', 'p3']);
    });

    it('answers a reply in the thread of the message above it', async () => {
      threadStore.value = [thread('p2', [message('r1', 25, { root_id: 'p2' })])];
      const wrapper = mountList({
        messages: [message('p1', 40), message('p2', 30, { reply_count: 1 }), message('p3', 20)],
      });
      await wrapper.find('li[data-thread-id="p2"] [data-testid="thread-footer-toggle"]').trigger('click');
      await reply(wrapper, 'r1').trigger('click');

      expect(postReplyTarget).toHaveBeenLastCalledWith(
        expect.objectContaining({
          postId: 'r1',
          threadId: 'p2',
          draft: expect.objectContaining({ rootId: 'p2' }),
        }),
      );
    });

    it('keeps one reply per thread: asking again elsewhere in it goes back to that one', async () => {
      threadStore.value = [thread('p2', [message('r1', 25, { root_id: 'p2' })])];
      const wrapper = mountList({
        messages: [message('p1', 40), message('p2', 30, { reply_count: 1 }), message('p3', 20)],
      });
      await reply(wrapper, 'p2').trigger('click');
      await reply(wrapper, 'r1').trigger('click');

      const composers = wrapper.findAll('[data-testid="reply-composer"]');
      expect(composers).toHaveLength(1);
      expect(
        wrapper.find('li[data-post-id="p2"]').element.nextElementSibling?.contains(composers[0]!.element),
      ).toBe(true);
    });

    // The count on a message paged back to is a snapshot, and a refresh only
    // reaches the newest page. The thread's own fetch is what shows the reply.
    it('shows a first reply under a message whose count has not caught up', async () => {
      const wrapper = mountList();
      await reply(wrapper, 'p2').trigger('click');
      expect(askedThreadIds()).toEqual(['p2']);
      expect(wrapper.find('[data-testid="thread-footer"]').exists()).toBe(false);

      threadStore.value = [thread('p2', [message('mine', 0, { root_id: 'p2' })])];
      await nextTick();

      const toggle = () => wrapper.find('li[data-thread-id="p2"] [data-testid="thread-footer-toggle"]');
      expect(toggle().attributes('text')).toBe('Verberg antwoorden');
      expect(postIds(wrapper)).toEqual(['p1', 'p2', 'mine', 'p3']);

      // Folded, the count on the message still says none: the fetch is what
      // keeps the footer there to open it again.
      await toggle().trigger('click');
      expect(postIds(wrapper)).toEqual(['p1', 'p2', 'p3']);
      expect(toggle().attributes('text')).toBe('Toon 1 antwoord');
    });

    it('without Collapsed Reply Threads answers in the thread a reply names, and fetches none', async () => {
      const wrapper = mountList({
        collapsedThreads: false,
        messages: [message('p1', 40), message('r1', 20, { root_id: 'p1' })],
      });
      await reply(wrapper, 'r1').trigger('click');

      expect(postReplyTarget).toHaveBeenLastCalledWith(
        expect.objectContaining({
          postId: 'r1',
          threadId: 'p1',
          draft: expect.objectContaining({ rootId: 'p1' }),
        }),
      );
      expect(askedThreadIds()).toEqual([]);
    });

    it('names a direct message as one in the reply', async () => {
      const wrapper = mountList({
        channel: { ...CHANNEL, channel_type: 'D', display_name: 'Noor Bakker', team_display_name: null },
      });
      await reply(wrapper, 'p1').trigger('click');
      expect(postReplyTarget).toHaveBeenLastCalledWith(
        expect.objectContaining({
          channelTarget: { kind: 'dm', name: 'Noor Bakker' },
          draft: expect.objectContaining({ channelType: 'D', teamDisplayName: null }),
        }),
      );
    });
  });

  // Mattermost refuses a post and a reaction there. Reading goes on.
  describe('an archived channel', () => {
    const archived = () =>
      mountList({
        channel: { ...CHANNEL, archived: true },
        messages: [
          message('p1', 40, { reactions: [{ emoji: 'tada', count: 1, mine: false }] }),
          message('p2', 30),
        ],
      });

    it('offers neither a reply nor a reaction on its messages', () => {
      const wrapper = archived();
      expect(wrapper.find('[data-testid="message-action-reply"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="message-action-react"]').exists()).toBe(false);
      expect(wrapper.findAll('[data-testid="message-action-more"]')).toHaveLength(2);
    });

    it('shows the reactions that are there without taking one', async () => {
      addReaction.mockClear();
      const wrapper = archived();
      const badge = wrapper.find('[aria-label="tada 1"]');
      expect(badge.attributes('aria-disabled')).toBe('true');

      await badge.trigger('click');
      expect(addReaction).not.toHaveBeenCalled();
      expect(wrapper.find('[aria-label="tada 1"]').exists()).toBe(true);
    });

    it('is not how an open channel reads', async () => {
      addReaction.mockClear();
      const wrapper = mountList({
        messages: [message('p1', 40, { reactions: [{ emoji: 'tada', count: 1, mine: false }] })],
      });
      expect(wrapper.find('[data-testid="message-action-reply"]').exists()).toBe(true);
      expect(wrapper.find('[data-testid="message-action-react"]').exists()).toBe(true);

      await wrapper.find('[aria-label="tada 1"]').trigger('click');
      expect(addReaction).toHaveBeenCalledTimes(1);
    });
  });

  // A failed lookup leaves the header blank. The page has no composer then.
  it('offers neither a reply nor a reaction in a channel Mattermost would not describe', async () => {
    addReaction.mockClear();
    const wrapper = mountList({
      channel: { ...CHANNEL, display_name: '' },
      messages: [message('p1', 40, { reactions: [{ emoji: 'tada', count: 1, mine: false }] })],
    });
    expect(wrapper.find('[data-testid="message-action-reply"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="message-action-react"]').exists()).toBe(false);

    await wrapper.find('[aria-label="tada 1"]').trigger('click');
    expect(addReaction).not.toHaveBeenCalled();
  });

  describe('a channel archived while a reply is open', () => {
    async function replying() {
      const wrapper = mountList();
      await wrapper
        .find('li[data-post-id="p2"] [data-testid="message-action-reply"]')
        .trigger('click');
      return wrapper;
    }
    const composer = (wrapper: ReturnType<typeof mountList>) =>
      wrapper.find('[data-testid="reply-composer"]');

    it('closes the reply, and keeps it closed when the channel opens again', async () => {
      const wrapper = await replying();
      expect(composer(wrapper).exists()).toBe(true);

      await wrapper.setProps({ channel: { ...CHANNEL, archived: true } });
      expect(composer(wrapper).exists()).toBe(false);

      await wrapper.setProps({ channel: CHANNEL });
      expect(wrapper.find('[data-testid="message-action-reply"]').exists()).toBe(true);
      expect(composer(wrapper).exists()).toBe(false);
    });

    it('moves focus from the composer to the message it answered, without scrolling', async () => {
      const wrapper = await replying();
      wrapper.find<HTMLElement>('[data-testid="send-reply"]').element.focus();
      const focus = vi.spyOn(HTMLElement.prototype, 'focus');

      await wrapper.setProps({ channel: { ...CHANNEL, archived: true } });
      await flushPromises();
      const calls = [...focus.mock.calls];
      focus.mockRestore();

      expect(document.activeElement).toBe(wrapper.find('li[data-post-id="p2"]').element);
      expect(calls).toEqual([[{ preventScroll: true }]]);
    });

    it('leaves focus alone when it was somewhere else', async () => {
      const wrapper = await replying();
      const field = document.body.appendChild(document.createElement('input'));
      field.focus();

      await wrapper.setProps({ channel: { ...CHANNEL, archived: true } });
      await flushPromises();
      expect(composer(wrapper).exists()).toBe(false);
      expect(document.activeElement).toBe(field);
    });
  });

  describe('opened at a message', () => {
    // A wrapper left mounted would answer the next test's thread as well: the
    // thread store is shared, and its watchers outlive the test.
    const opened: ReturnType<typeof mountList>[] = [];

    function open(props: Partial<InstanceType<typeof ChannelMessages>['$props']> = {}) {
      const wrapper = mountList(props);
      opened.push(wrapper);
      return wrapper;
    }

    afterEach(() => {
      for (const wrapper of opened.splice(0)) wrapper.unmount();
      vi.restoreAllMocks();
    });

    /** The elements scrolled into view, by post id, with how. */
    function scrolls(): [string | null, unknown][] {
      return scrollIntoView.mock.calls.map(([how], i) => [
        (scrollIntoView.mock.contexts[i] as Element).getAttribute('data-post-id'),
        how,
      ]);
    }

    function framed(wrapper: ReturnType<typeof mountList>): string[] {
      return wrapper.findAll('li[data-saved="true"]').map((li) => li.attributes('data-post-id')!);
    }

    it('opens there instead of at the end', () => {
      open({ anchorId: 'p2', anchorRootId: 'p2' });
      expect(scrolls()).toEqual([['p2', { block: 'center' }]]);
    });

    it('keeps it in view for the frames in which the page settles, then lets go', () => {
      const frames: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
      open({ anchorId: 'p2', anchorRootId: 'p2' });

      let run = 0;
      while (frames.length > 0 && run < 50) {
        frames.shift()!(0);
        run += 1;
      }
      expect(run).toBe(10);
      expect(scrolls()).toHaveLength(11);
      expect(new Set(scrolls().map(([id]) => id))).toEqual(new Set(['p2']));
    });

    it('frames it and marks it current, and no other message', () => {
      const wrapper = open({ anchorId: 'p2', anchorRootId: 'p2' });
      expect(framed(wrapper)).toEqual(['p2']);
      expect(wrapper.find('li[data-post-id="p2"]').attributes('aria-current')).toBe('true');
      expect(wrapper.find('li[data-post-id="p1"]').attributes('aria-current')).toBeUndefined();
      expect(wrapper.find('li[data-post-id="p3"]').attributes('aria-current')).toBeUndefined();
    });

    describe('focus', () => {
      function elsewhere(): HTMLElement {
        const field = document.body.appendChild(document.createElement('input'));
        field.focus();
        return field;
      }

      it('goes to the message, without scrolling to it', () => {
        const focus = vi.spyOn(HTMLElement.prototype, 'focus');
        const wrapper = open({ anchorId: 'p2', anchorRootId: 'p2' });
        const li = wrapper.find('li[data-post-id="p2"]').element;
        expect(document.activeElement).toBe(li);
        expect(li.getAttribute('tabindex')).toBe('-1');
        expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
      });

      describe('on a message that is not rendered yet', () => {
        // In a browser focus() does nothing on a row whose nldd-box has not
        // drawn its slot. happy-dom focuses anything, so the first calls are
        // made to miss.
        function openUnrendered(misses: number) {
          const frames: FrameRequestCallback[] = [];
          vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
          const real = HTMLElement.prototype.focus;
          let left = misses;
          const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
            this: HTMLElement,
            options?: FocusOptions,
          ) {
            if (left-- > 0) return;
            real.call(this, options);
          });
          const wrapper = open({ anchorId: 'p2', anchorRootId: 'p2' });
          const li = wrapper.find('li[data-post-id="p2"]').element;
          const settle = () => {
            for (let run = 0; frames.length > 0 && run < 100; run += 1) frames.shift()!(0);
          };
          return { focus, li, settle };
        }

        it('tries again on the next frames, until it lands', () => {
          const { focus, li, settle } = openUnrendered(3);
          expect(document.activeElement).toBe(document.body);
          settle();
          expect(document.activeElement).toBe(li);
          expect(focus).toHaveBeenCalledTimes(4);
        });

        it('lets go after the frames in which the page settles', () => {
          const { focus, settle } = openUnrendered(Infinity);
          settle();
          expect(document.activeElement).toBe(document.body);
          expect(focus).toHaveBeenCalledTimes(11);
        });

        it('stops once the reader has moved', () => {
          const { focus, settle } = openUnrendered(Infinity);
          window.dispatchEvent(new Event('wheel'));
          settle();
          expect(focus).toHaveBeenCalledTimes(1);
        });

        it('stops once the reader has put focus somewhere', () => {
          const { focus, settle } = openUnrendered(1);
          const field = document.body.appendChild(document.createElement('input'));
          field.focus();
          settle();
          expect(document.activeElement).toBe(field);
          expect(focus).toHaveBeenCalledTimes(2);
        });
      });

      it('stays where the reader has put it', () => {
        const field = elsewhere();
        open({ anchorId: 'p2', anchorRootId: 'p2' });
        expect(document.activeElement).toBe(field);
      });

      it('goes nowhere without a message to open at', () => {
        open();
        expect(document.activeElement).toBe(document.body);
      });

      it('waits for a reply until its thread has loaded', async () => {
        const wrapper = open({ anchorId: 'r1', anchorRootId: 'p2' });
        expect(document.activeElement).toBe(document.body);

        threadStore.value = [thread('p2', [message('r1', 25, { root_id: 'p2' })])];
        await flushPromises();
        expect(document.activeElement).toBe(wrapper.find('li[data-post-id="r1"]').element);
      });

      it('is not taken from the reader when that thread loads', async () => {
        open({ anchorId: 'r1', anchorRootId: 'p2' });
        const field = elsewhere();
        threadStore.value = [thread('p2', [message('r1', 25, { root_id: 'p2' })])];
        await flushPromises();
        expect(document.activeElement).toBe(field);
      });
    });

    it('frames nothing without one', () => {
      expect(framed(open())).toEqual([]);
    });

    it('reads a message taller than the window from its start', () => {
      vi.stubGlobal('innerHeight', 800);
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        height: 2400,
      } as DOMRect);
      open({ anchorId: 'p2', anchorRootId: 'p2' });
      expect(scrolls()).toEqual([['p2', { block: 'start' }]]);
    });

    it('keeps the actions and the Mattermost link of the framed message', () => {
      const wrapper = open({ anchorId: 'p2', anchorRootId: 'p2' });
      const li = wrapper.find('li[data-post-id="p2"]');
      expect(li.find('[data-testid="message-action-reply"]').exists()).toBe(true);
      expect(li.find('[data-testid="promote-menu"]').attributes('data-permalink')).toBe(
        'https://mm.example/rijk/pl/p2',
      );
    });

    it('scrolls nowhere and frames nothing when the message is not among those drawn', () => {
      const wrapper = open({ anchorId: 'weg', anchorRootId: 'weg' });
      expect(scrolls()).toEqual([]);
      expect(framed(wrapper)).toEqual([]);
      expect(postIds(wrapper)).toEqual(['p1', 'p2', 'p3']);
    });

    it('takes an id that would break a selector as an id like any other', () => {
      const wrapper = open({ anchorId: '"],*', anchorRootId: '"],*' });
      expect(scrolls()).toEqual([]);
      expect(framed(wrapper)).toEqual([]);
    });

    // Without Collapsed Reply Threads a reply is a channel message: the answer
    // names the reply itself, and no thread is fetched for it.
    it('finds a reply in the channel itself without collapsed threads', () => {
      const wrapper = open({
        collapsedThreads: false,
        messages: [message('p1', 40), message('p2', 30), message('r1', 20, { root_id: 'p1' })],
        anchorId: 'r1',
        anchorRootId: 'r1',
      });
      expect(scrolls()).toEqual([['r1', { block: 'center' }]]);
      expect(framed(wrapper)).toEqual(['r1']);
      expect(askedThreadIds()).toEqual([]);
    });

    describe('that is a reply under collapsed threads', () => {
      const withThread = () => [
        message('p1', 40),
        message('p2', 30, { reply_count: 3, last_reply_at: new Date(NOW - 5 * 60_000).toISOString() }),
        message('p3', 20),
      ];
      const replies = () => [1, 2, 3].map((n) => message(`r${n}`, 29 - n, { root_id: 'p2' }));
      const toggle = (wrapper: ReturnType<typeof mountList>) =>
        wrapper.find('li[data-thread-id="p2"] [data-testid="thread-footer-toggle"]');

      it('opens its thread unasked, and stays at the message it answers while that loads', () => {
        pendingThreads.value = ['p2'];
        const wrapper = open({ messages: withThread(), anchorId: 'r2', anchorRootId: 'p2' });

        expect(askedThreadIds()).toEqual(['p2']);
        expect(toggle(wrapper).attributes('text')).toBe('Antwoorden laden...');
        expect(scrolls()).toEqual([['p2', { block: 'center' }]]);
        // The reply is what was asked for, not the message it answers.
        expect(framed(wrapper)).toEqual([]);
      });

      it('brings the reply into view and frames it once the thread has loaded', async () => {
        const wrapper = open({ messages: withThread(), anchorId: 'r2', anchorRootId: 'p2' });
        scrollIntoView.mockClear();

        threadStore.value = [thread('p2', replies())];
        await flushPromises();

        expect(postIds(wrapper)).toEqual(['p1', 'p2', 'r1', 'r2', 'r3', 'p3']);
        expect(scrolls()).toEqual([['r2', { block: 'center' }]]);
        expect(framed(wrapper)).toEqual(['r2']);
        expect(wrapper.find('li[data-post-id="r2"]').attributes('aria-current')).toBe('true');
        expect(toggle(wrapper).attributes('expanded')).toBe('true');
      });

      it('opens at the reply at once when its thread is already there', () => {
        threadStore.value = [thread('p2', replies())];
        const wrapper = open({ messages: withThread(), anchorId: 'r2', anchorRootId: 'p2' });
        expect(scrolls()).toEqual([['r2', { block: 'center' }]]);
        expect(framed(wrapper)).toEqual(['r2']);
      });

      it('offers another try when the thread will not load, and goes to the reply when it does', async () => {
        failedThreads.value = ['p2'];
        const wrapper = open({ messages: withThread(), anchorId: 'r2', anchorRootId: 'p2' });
        expect(toggle(wrapper).attributes('text')).toBe('Opnieuw proberen');
        scrollIntoView.mockClear();

        failedThreads.value = [];
        threadStore.value = [thread('p2', replies())];
        await flushPromises();
        expect(scrolls()).toEqual([['r2', { block: 'center' }]]);
      });

      const press = (key: string) =>
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

      it.each<[string, (wrapper: ReturnType<typeof mountList>) => unknown]>([
        ['turned the wheel', () => document.body.dispatchEvent(new Event('wheel', { bubbles: true }))],
        ['dragged the page', () => document.body.dispatchEvent(new Event('touchmove', { bubbles: true }))],
        ['pressed Page Down', () => press('PageDown')],
        ['pressed space', () => press(' ')],
        ['tabbed on', () => press('Tab')],
        ['paged back', (w) => w.find('[data-testid="earlier-messages"]').trigger('click')],
        ['paged forward', (w) => w.find('[data-testid="later-messages"]').trigger('click')],
        ['started a reply', (w) => w.findAll('[data-testid="message-action-reply"]')[1]!.trigger('click')],
      ])('does not pull back a reader who %s while the thread loaded', async (_what, move) => {
        const wrapper = open({
          messages: withThread(),
          anchorId: 'r2',
          anchorRootId: 'p2',
          hasEarlier: true,
          hasLater: true,
        });
        scrollIntoView.mockClear();
        await move(wrapper);
        threadStore.value = [thread('p2', replies())];
        await flushPromises();

        expect(framed(wrapper)).toEqual(['r2']);
        expect(scrolls()).toEqual([]);
        expect(document.activeElement).toBe(document.body);
      });

      it('still goes to the reply after a key that moves nothing', async () => {
        open({ messages: withThread(), anchorId: 'r2', anchorRootId: 'p2' });
        scrollIntoView.mockClear();
        press('Shift');
        threadStore.value = [thread('p2', replies())];
        await flushPromises();
        expect(scrolls()).toEqual([['r2', { block: 'center' }]]);
      });

      it('goes to the reply when a reader who had moved asks for its thread again', async () => {
        failedThreads.value = ['p2'];
        const wrapper = open({ messages: withThread(), anchorId: 'r2', anchorRootId: 'p2' });
        press('PageDown');
        scrollIntoView.mockClear();

        await toggle(wrapper).trigger('click');
        failedThreads.value = [];
        threadStore.value = [thread('p2', replies())];
        await flushPromises();
        expect(scrolls()).toEqual([['r2', { block: 'center' }]]);
      });

      it('stops listening for a move when the page closes', () => {
        const added = vi.spyOn(window, 'addEventListener');
        const removed = vi.spyOn(window, 'removeEventListener');
        const moves = (spy: typeof added | typeof removed) =>
          spy.mock.calls.map(([type]) => type).filter((t) => ['wheel', 'touchmove', 'keydown'].includes(t));
        const wrapper = open({ messages: withThread(), anchorId: 'r2', anchorRootId: 'p2' });
        const count = moves(added).length;
        expect(count).toBeGreaterThanOrEqual(3);
        wrapper.unmount();
        opened.length = 0;
        expect(moves(removed)).toHaveLength(count);
      });

      it('does not pull the reader back when they fold the thread and open it again', async () => {
        threadStore.value = [thread('p2', replies())];
        const wrapper = open({ messages: withThread(), anchorId: 'r2', anchorRootId: 'p2' });
        scrollIntoView.mockClear();

        await toggle(wrapper).trigger('click');
        expect(postIds(wrapper)).toEqual(['p1', 'p2', 'p3']);
        await toggle(wrapper).trigger('click');
        await flushPromises();

        expect(framed(wrapper)).toEqual(['r2']);
        expect(scrolls()).toEqual([]);
      });

      it('stays at the message it answers when the reply is no longer in the thread', async () => {
        const wrapper = open({ messages: withThread(), anchorId: 'r9', anchorRootId: 'p2' });
        scrollIntoView.mockClear();
        threadStore.value = [thread('p2', replies())];
        await flushPromises();

        expect(postIds(wrapper)).toEqual(['p1', 'p2', 'r1', 'r2', 'r3', 'p3']);
        expect(framed(wrapper)).toEqual([]);
        expect(scrolls()).toEqual([]);
      });

      it('leaves the other threads folded', () => {
        open({
          messages: [...withThread(), message('p4', 10, { reply_count: 2 })],
          anchorId: 'r2',
          anchorRootId: 'p2',
        });
        expect(askedThreadIds()).toEqual(['p2']);
      });
    });

    describe('while the channel goes on after what is shown', () => {
      const later = (wrapper: ReturnType<typeof mountList>) =>
        wrapper.find('[data-testid="later-messages"]');
      const grown = () => [
        message('p1', 40),
        message('p2', 30),
        message('p3', 20),
        message('p4', 10),
        message('p5', 5),
      ];

      function nearTheEnd(): void {
        vi.stubGlobal('innerHeight', 800);
        vi.stubGlobal('scrollY', 2200);
        Object.defineProperty(document.documentElement, 'scrollHeight', {
          configurable: true,
          value: 3000,
        });
      }

      function window(props: Partial<InstanceType<typeof ChannelMessages>['$props']> = {}) {
        return open({ anchorId: 'p2', anchorRootId: 'p2', hasLater: true, ...props });
      }

      it('offers the later messages under the list, and asks on a click', async () => {
        const wrapper = window();
        expect(later(wrapper).attributes('text')).toBe('Toon latere berichten');
        const list = wrapper.find('ul').element;
        expect(
          list.compareDocumentPosition(later(wrapper).element) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();

        await later(wrapper).trigger('click');
        expect(wrapper.emitted('loadLater')).toHaveLength(1);
        expect(wrapper.emitted('loadEarlier')).toBeUndefined();
      });

      it('does not offer them on the channel page itself', () => {
        expect(later(open()).exists()).toBe(false);
        expect(later(open({ anchorId: 'p2', anchorRootId: 'p2' })).exists()).toBe(false);
      });

      it('says a page is on its way and takes no second click meanwhile', async () => {
        const wrapper = window({ loadingLater: true });
        expect(later(wrapper).attributes('text')).toBe('Latere berichten laden...');
        await later(wrapper).trigger('click');
        expect(wrapper.emitted('loadLater')).toBeUndefined();
      });

      it('says so when a page will not load, and keeps the button for another try', () => {
        const wrapper = window({ laterFailed: true });
        const alerts = wrapper.findAll('[role="alert"]');
        expect(alerts.map((a) => a.text())).toEqual(['Latere berichten laden is mislukt.']);
        expect(later(wrapper).exists()).toBe(true);
      });

      // On the channel page a new newest message this close to the end is
      // followed ("is followed when one arrives while the reader is at the
      // end"). A later page is not news, and the reader is at its first line.
      it('leaves the reader where they are when a later page lands', async () => {
        nearTheEnd();
        const wrapper = window();
        scrollIntoView.mockClear();

        await wrapper.setProps({ messages: grown() });
        await flushPromises();
        expect(postIds(wrapper)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
        expect(scrolls()).toEqual([]);
        expect(scrollIntoView).not.toHaveBeenCalled();
      });

      it('leaves them there too when that page is the last one', async () => {
        nearTheEnd();
        const wrapper = window();
        scrollIntoView.mockClear();

        await wrapper.setProps({ messages: grown(), hasLater: false });
        await flushPromises();
        expect(later(wrapper).exists()).toBe(false);
        expect(scrollIntoView).not.toHaveBeenCalled();
      });

      it('follows a new message again once the window has reached the end', async () => {
        nearTheEnd();
        const wrapper = window();
        await wrapper.setProps({ messages: grown(), hasLater: false });
        await flushPromises();
        scrollIntoView.mockClear();

        await wrapper.setProps({ messages: [...grown(), message('p6', 0)] });
        await flushPromises();
        expect(scrollIntoView).toHaveBeenCalledWith({ block: 'end' });
      });

      // A reply is drawn through its thread's own fetch, or with the newest
      // page. A window has no newest page.
      describe('answering', () => {
        const replies = (wrapper: ReturnType<typeof mountList>) =>
          wrapper.findAll('[data-testid="message-action-reply"]');

        it('is not offered without collapsed threads: the reply would not show', () => {
          const wrapper = window({ collapsedThreads: false });
          expect(replies(wrapper)).toHaveLength(0);
          expect(wrapper.findAll('[data-testid="message-action-react"]')).toHaveLength(3);
        });

        it('goes into the thread only with collapsed threads', async () => {
          const wrapper = window();
          expect(replies(wrapper)).toHaveLength(3);
          await replies(wrapper)[1]!.trigger('click');

          expect(wrapper.find('[data-testid="reply-composer"]').exists()).toBe(true);
          expect(vi.mocked(postReplyTarget).mock.results.at(-1)!.value.options.destination).toBe(false);
        });

        it.each([true, false])(
          'is as on the channel page once nothing later is left (collapsed threads: %s)',
          async (collapsedThreads) => {
            const wrapper = window({ collapsedThreads });
            await wrapper.setProps({ hasLater: false });
            expect(replies(wrapper)).toHaveLength(3);
            await replies(wrapper)[1]!.trigger('click');

            expect(wrapper.find('[data-testid="reply-composer"]').exists()).toBe(true);
            expect(vi.mocked(postReplyTarget).mock.results.at(-1)!.value.options.destination).toBe(true);
          },
        );
      });

      describe('with the keyboard on the button', () => {
        function focusLater(wrapper: ReturnType<typeof mountList>): HTMLElement {
          const button = later(wrapper).element as HTMLElement;
          button.tabIndex = 0;
          button.focus();
          expect(document.activeElement).toBe(button);
          return button;
        }

        it('moves focus to the first message the page brought, without scrolling to it', async () => {
          const wrapper = window();
          focusLater(wrapper);
          const focus = vi.spyOn(HTMLElement.prototype, 'focus');

          await wrapper.setProps({ messages: grown() });
          await flushPromises();

          const first = wrapper.find('li[data-post-id="p4"]').element;
          expect(document.activeElement).toBe(first);
          expect(first.getAttribute('tabindex')).toBe('-1');
          expect(focus).toHaveBeenCalledWith({ preventScroll: true });
        });

        it('moves it there as well when the last page takes the button away', async () => {
          const wrapper = window();
          focusLater(wrapper);

          await wrapper.setProps({ messages: grown(), hasLater: false });
          await flushPromises();
          expect(document.activeElement).toBe(wrapper.find('li[data-post-id="p4"]').element);
        });

        it('moves it to the last message when the last page brought nothing', async () => {
          const wrapper = window();
          focusLater(wrapper);

          await wrapper.setProps({ hasLater: false });
          await flushPromises();
          expect(document.activeElement).toBe(wrapper.find('li[data-post-id="p3"]').element);
        });

        it('leaves focus alone when it was somewhere else', async () => {
          const wrapper = window();
          await wrapper.setProps({ messages: grown(), hasLater: false });
          await flushPromises();
          // Where opening at a message put it.
          expect(document.activeElement).toBe(wrapper.find('li[data-post-id="p2"]').element);
          expect(wrapper.find('li[data-post-id="p4"]').attributes('tabindex')).toBeUndefined();
        });

        it('leaves focus on the button while a page is still on its way', async () => {
          const wrapper = window();
          const button = focusLater(wrapper);
          await wrapper.setProps({ loadingLater: true });
          await flushPromises();
          expect(document.activeElement).toBe(button);
        });
      });
    });
  });

  it('resolves @-mentions against this account and channel, replies included', async () => {
    threadStore.value = [thread('p2', [message('r1', 25, { root_id: 'p2', message: 'dank @bob' })])];
    const wrapper = mountList({
      messages: [message('p1', 40, { message: 'vraag aan @alice' }), message('p2', 30, { reply_count: 1 })],
    });
    const names = () => toValue(useResolvedMentions.mock.calls.at(-1)![2] as MaybeRefOrGetter<string[]>);
    expect(useResolvedMentions.mock.calls.at(-1)!.slice(0, 2)).toEqual(['a1', 'c1']);
    expect(names()).toEqual(['alice']);

    await wrapper.find('[data-testid="thread-footer-toggle"]').trigger('click');
    expect(names()).toEqual(['alice', 'bob']);
  });

  it('draws what the page puts under the newest message', () => {
    const wrapper = mount(ChannelMessages, {
      props: {
        accountId: 'a1',
        channel: CHANNEL,
        messages: [message('p1', 40)],
        collapsedThreads: true,
        currentUser: CURRENT_USER,
        hasEarlier: false,
        loadingEarlier: false,
        earlierFailed: false,
      },
      slots: { end: '<button data-testid="after">Nieuw bericht</button>' },
    });
    const list = wrapper.find('ul').element;
    const after = wrapper.find('[data-testid="after"]').element;
    expect(list.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
