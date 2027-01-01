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
