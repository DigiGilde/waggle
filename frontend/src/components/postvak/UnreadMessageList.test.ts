import { computed, nextTick, ref, toValue, type MaybeRefOrGetter } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import type { PostvakRowData } from '../../api/unread';
import type { ThreadMessage, ThreadPostsResponse, UnreadPostsResponse } from '../../types/api';

const {
  useUnreadChannelPosts,
  useUnreadThreadPosts,
  markChannel,
  markChannelReadAll,
  markThread,
  setFollowing,
  addReaction,
  removeReaction,
  addCardReaction,
  removeCardReaction,
  useResolvedMentions,
} = vi.hoisted(() => ({
  useUnreadChannelPosts: vi.fn(),
  useUnreadThreadPosts: vi.fn(),
  markChannel: vi.fn(),
  markChannelReadAll: vi.fn(),
  markThread: vi.fn(),
  setFollowing: vi.fn(),
  addReaction: vi.fn(),
  removeReaction: vi.fn(),
  addCardReaction: vi.fn(),
  removeCardReaction: vi.fn(),
  useResolvedMentions: vi.fn(),
}));

vi.mock('../../api/unread', () => ({
  DEFAULT_UNREAD_WINDOW: { before: 0, after: 30 },
  MAX_UNREAD_WINDOW: 200,
  useUnreadChannelPosts,
  useUnreadThreadPosts,
  useMarkChannelRead: () => ({ mutateAsync: markChannel }),
  useMarkChannelReadAll: () => ({ mutateAsync: markChannelReadAll }),
  useMarkThreadRead: () => ({ mutateAsync: markThread }),
  useSetThreadFollowing: () => ({ mutateAsync: setFollowing }),
  useAddPostvakReaction: () => ({ mutate: addReaction }),
  useRemovePostvakReaction: () => ({ mutate: removeReaction }),
}));
// The card-scoped route the reaction bar also knows about: mocked so a call
// down that path in the Postvak is visible as one, not as a missing provider.
vi.mock('../../api/hooks', () => ({
  useAddReaction: () => ({ mutate: addCardReaction }),
  useRemoveReaction: () => ({ mutate: removeCardReaction }),
  // The message menu builds its Mattermost link off the account's server.
  useAccounts: () => ({ data: ref({ accounts: [{ id: 'a1', base_url: 'https://mm.example/api/v4' }] }) }),
  useSettings: () => ({ data: ref({ open_links_in_desktop_app: false }) }),
}));
vi.mock('../../api/mentions', () => ({ useResolvedMentions }));
// Owns the promote mutation, and is tested on its own; here it only has to be
// reachable from the action bar.
vi.mock('./MessagePromoteMenu.vue', () => ({
  default: {
    name: 'MessagePromoteMenu',
    template: '<nldd-menu data-testid="promote-menu" />',
  },
}));
vi.mock('../composer/EmojiPicker.vue', () => ({
  default: {
    name: 'EmojiPicker',
    emits: ['select', 'close'],
    template:
      '<div data-testid="emoji-picker"><button data-testid="pick-plus-one" @click="$emit(\'select\', { name: \'+1\' })">+1</button></div>',
  },
}));
// The shared composer needs a query client and the editor custom element;
// what this file tests is which message it is mounted under, and with which
// target - so it is stubbed down to exactly that.
const { composerContent, routerPush } = vi.hoisted(() => ({
  composerContent: { value: false },
  routerPush: vi.fn(),
}));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: routerPush }) }));
vi.mock('../composer/ReplyComposer.vue', () => ({
  default: {
    name: 'ReplyComposer',
    props: { target: { type: Object, required: true } },
    methods: {
      focus() {},
      hasContent() {
        return composerContent.value;
      },
    },
    template: '<div data-testid="reply-composer">{{ target.accessibleLabel }}</div>',
  },
}));

// The thread id a target is built with lives in the target's closure, not on
// the object, so the call is what a test can see.
vi.mock('../composer/replyTarget', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../composer/replyTarget')>();
  return { ...actual, postReplyTarget: vi.fn(actual.postReplyTarget) };
});

vi.mock('../../lib/statusNotification', () => ({ showStatusNotification: vi.fn(), STATUS_UNDO_WINDOW_MS: 5_000 }));
vi.mock('../notifications', () => ({
  notificationBus: { add: vi.fn() },
  NOTIFICATION_DURATION_MS: 5000,
}));

import { notificationBus } from '../notifications';
import { _resetMentionCache } from '../../lib/mentionCache';

import { postReplyTarget } from '../composer/replyTarget';
import { runOpenForReply } from '../../lib/cardActionBridge';
import { createShortcutDispatcher } from '../../lib/shortcuts';

import UnreadMessageList from './UnreadMessageList.vue';

// happy-dom has no IntersectionObserver; the stub hands the callback back so
// the test decides which messages were on screen. Two observers live in the
// component - seen-tracking and the auto-load sentinel - and they are told
// apart by what they observe, so one does not answer for the other.
let observerCallback: IntersectionObserverCallback = () => {};
let sentinelCallback: IntersectionObserverCallback = () => {};
const targets = new Map<string, Element>();

function installObserver(): void {
  targets.clear();
  observerCallback = () => {};
  sentinelCallback = () => {};
  class FakeObserver {
    cb: IntersectionObserverCallback;
    constructor(cb: IntersectionObserverCallback) {
      this.cb = cb;
    }
    observe(el: Element) {
      const id = el.getAttribute('data-post-id');
      if (id) {
        targets.set(id, el);
        observerCallback = this.cb;
        return;
      }
      sentinelCallback = this.cb;
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  vi.stubGlobal('IntersectionObserver', FakeObserver);
}

/** Scroll `postId` fully past: its bottom edge lands above the viewport bottom. */
async function scrollPast(postId: string): Promise<void> {
  const target = targets.get(postId);
  if (!target) throw new Error(`no observed element for ${postId}`);
  observerCallback(
    [
      {
        target,
        boundingClientRect: { bottom: 400 } as DOMRectReadOnly,
        rootBounds: { bottom: 800, top: 0 } as DOMRectReadOnly,
        intersectionRatio: 1,
        intersectionRect: {} as DOMRectReadOnly,
        isIntersecting: true,
        time: 0,
      },
    ],
    {} as IntersectionObserver,
  );
  await nextTick();
}

/** Scroll to the end of the loaded window: the sentinel comes into view. */
async function scrollToEnd(): Promise<void> {
  sentinelCallback(
    [{ isIntersecting: true } as IntersectionObserverEntry],
    {} as IntersectionObserver,
  );
  await nextTick();
}

// A fixed clock: several assertions rebuild a fixture to name its timestamp,
// and Date.now() moving in between would put the two a millisecond apart.
const NOW = Date.now();

function message(id: string, minutesAgo: number): ThreadMessage {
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
  };
}

const CURRENT_USER = { user_id: 'me', username: 'me', display_name: 'Ik', avatar_version: 0 };

function makeRow(overrides: Partial<PostvakRowData> = {}): PostvakRowData {
  return {
    channel_id: 'c1',
    channel_type: 'O',
    display_name: 'algemeen',
    team_id: 't1',
    team_display_name: 'Rijk',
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

function channelData(overrides: Partial<UnreadPostsResponse> = {}) {
  const messages = [message('p1', 40), message('p2', 30), message('p3', 20), message('p4', 10)];
  return ref<UnreadPostsResponse>({
    channel_id: 'c1',
    unread_count: 3,
    unread_post_ids: ['p2', 'p3', 'p4'],
    messages,
    has_earlier: false,
    current_user: CURRENT_USER,
    ...overrides,
  });
}

function threadData(
  threadId: string,
  messages: ThreadMessage[],
  unreadIds: string[],
): ThreadPostsResponse {
  return {
    thread_id: threadId,
    channel_id: 'c1',
    unread_post_ids: unreadIds,
    messages,
    current_user: CURRENT_USER,
  };
}

/** The threads of the expanded row, as the combined query hands them over. */
function mockThreads(threads: ThreadPostsResponse[], extra: Record<string, unknown> = {}) {
  useUnreadThreadPosts.mockReturnValue(
    ref({ threads, isLoading: false, failedCount: 0, refetch: vi.fn(async () => {}), ...extra }),
  );
}

// refetch() resolves with a query result and never throws, so the mock has to
// answer with one: reading `isError` off `undefined` is not what the component
// meets in the browser.
function mockChannel(
  data: ReturnType<typeof channelData> | undefined,
  refetch = vi.fn(async () => ({ isError: false, data: data?.value })),
) {
  useUnreadChannelPosts.mockReturnValue({
    data: data ?? ref(undefined),
    isLoading: ref(false),
    isError: ref(false),
    isFetching: ref(false),
    isPlaceholderData: ref(false),
    refetch,
  });
  mockThreads([]);
}

/** A channel with two threads interleaved into it: c1 c2 [a1] [b1] p3 p4. */
function interleavedRow() {
  const channel = channelData({
    messages: [message('p1', 40), message('p2', 30), message('p3', 10), message('p4', 5)],
    unread_post_ids: ['p2', 'p3', 'p4'],
  });
  mockChannel(channel);
  mockThreads([
    threadData(
      'ta',
      [{ ...message('ta', 60), is_root: true }, message('a1', 25), message('a2', 15)],
      ['a1', 'a2'],
    ),
    threadData('tb', [{ ...message('tb', 60), is_root: true }, message('b1', 20)], ['b1']),
  ]);
  return makeRow({
    threads: [
      { id: 'ta' },
      { id: 'tb' },
    ],
  });
}

beforeEach(() => {
  // The fixtures are timed against NOW and the component formats "40 min
  // geleden" against the clock; a slow run must not move one past the other.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  installObserver();
  useUnreadChannelPosts.mockReset();
  useUnreadThreadPosts.mockReset();
  markChannel.mockReset();
  markChannelReadAll.mockReset();
  markThread.mockReset();
  setFollowing.mockReset();
  addReaction.mockReset();
  removeReaction.mockReset();
  addCardReaction.mockReset();
  removeCardReaction.mockReset();
  vi.mocked(notificationBus.add).mockReset();
  vi.mocked(postReplyTarget).mockClear();
  _resetMentionCache();
  useResolvedMentions.mockReset();
  useResolvedMentions.mockReturnValue({ data: ref({}) });
  markChannel.mockResolvedValue({ channel_id: 'c1', previous_last_viewed_at: 0 });
  markChannelReadAll.mockResolvedValue({ channel_id: 'c1', previous_last_viewed_at: 0 });
  markThread.mockResolvedValue({ previous_last_viewed_at: 0 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('UnreadMessageList', () => {
  // Read history is on request, so nothing marks where it ends: no divider,
  // and no frame on the unread messages either.
  it('draws the messages with no divider and no unread frame', () => {
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    expect(wrapper.findAll('li[data-post-id]')).toHaveLength(4);
    expect(wrapper.find('[role="separator"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Nieuwe berichten');

    // p1 is read history, p2 the first unread one. They are the same component
    // now, so "no frame" is: the unread one carries nothing the read one does
    // not - the saved-post marker included.
    const read = wrapper.find('li[data-post-id="p1"]');
    const unread = wrapper.find('li[data-post-id="p2"]');
    expect(read.attributes('data-unread')).toBeUndefined();
    expect(unread.attributes('data-unread')).toBe('true');
    expect(unread.classes().sort()).toEqual(read.classes().sort());
    expect(unread.attributes('data-saved')).toBeUndefined();
  });

  it('keeps the header on one line, with the body under it', () => {
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    const first = wrapper.find('li[data-post-id="p1"]');
    expect(first.find('nldd-avatar').exists()).toBe(true);
    expect(first.text()).toContain('Sam Jansen');
    expect(first.find('.wg-prose').text()).toContain('bericht p1');
  });

  // Only that the bodies go through renderSafeMarkdown: DOMPurify's attribute
  // filtering does not survive happy-dom (measured - an ALLOWED_ATTR sanitize
  // there keeps `onerror`), so asserting the XSS half here would prove nothing.
  it('renders message bodies through the shared markdown path', () => {
    const data = channelData();
    data.value.messages[0]!.message = '**vet** :see_no_evil:';
    mockChannel(data);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    expect(wrapper.html()).toContain('<strong>vet</strong>');
    expect(wrapper.html()).toContain('🙈');
  });

  // The stream handed every message an empty mention map, so an @-mention
  // stayed plain text here while the same message on a card was a link.
  it('resolves @-mentions against the row\'s own account and channel', () => {
    const data = channelData();
    data.value.messages[0]!.message = 'vraag aan @alice';
    mockChannel(data);
    useResolvedMentions.mockReturnValue({
      data: ref({
        alice: {
          user_id: 'u-alice',
          username: 'alice',
          display_name: 'Alice de Vries',
          avatar_version: 0,
          position: '',
        },
      }),
    });
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    const [accountId, channelId, names] = useResolvedMentions.mock.calls[0]!;
    expect([accountId, channelId, names.value]).toEqual(['a1', 'c1', ['alice']]);
    const mention = wrapper.find('button.mm-mention[data-mm-user="alice"]');
    expect(mention.exists()).toBe(true);
    expect(mention.text()).toContain('Alice de Vries');
  });

  it('resolves the @-mentions in a thread\'s own message, which is only context', () => {
    mockChannel(channelData());
    mockThreads([
      threadData(
        'ta',
        [{ ...message('ta', 60), is_root: true, message: 'wie weet dit, @bob?' }, message('a1', 25)],
        ['a1'],
      ),
    ]);
    mount(UnreadMessageList, { props: { row: makeRow({ threads: [{ id: 'ta' }] }) } });

    expect(useResolvedMentions.mock.calls[0]![2].value).toEqual(['bob']);
  });

  // A message with a file showed nothing where the file was: the stream drew
  // its own message row, and that one had no attachments in it at all.
  it('renders the attachments of a stream message, account-scoped', () => {
    const data = channelData();
    data.value.messages[0]!.attachments = [
      { id: 'f-1', name: 'notulen.pdf', mime_type: 'application/pdf' },
      { id: 'f-2', name: 'plaatje.png', mime_type: 'image/png' },
    ];
    mockChannel(data);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    const first = wrapper.find('li[data-post-id="p1"]');
    expect(first.find('nldd-button[text="notulen.pdf"]').exists()).toBe(true);
    // The file proxy is scoped to the linked account, so the row's own id has
    // to reach the URL - without it the fetch is a 404.
    expect(
      first.find('nldd-icon-button[href="/api/mm/file/f-1?account_id=a1&disposition=attachment"]').exists(),
    ).toBe(true);
    expect(first.find('img[src="/api/mm/file/f-2?account_id=a1"]').exists()).toBe(true);
  });

  it('opens an image attachment of a stream message in the lightbox', async () => {
    const data = channelData();
    data.value.messages[0]!.attachments = [
      { id: 'f-2', name: 'plaatje.png', mime_type: 'image/png' },
    ];
    mockChannel(data);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await wrapper.find('[aria-label="Afbeelding plaatje.png vergroten"]').trigger('click');

    expect(wrapper.findComponent({ name: 'ImageLightbox' }).exists()).toBe(true);
  });

  it('steps through the images of a message in the lightbox', async () => {
    const data = channelData();
    data.value.messages[0]!.attachments = [
      { id: 'f-1', name: 'eerste.png', mime_type: 'image/png' },
      { id: 'f-2', name: 'tweede.png', mime_type: 'image/png' },
    ];
    mockChannel(data);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await wrapper.find('[aria-label="Afbeelding eerste.png vergroten"]').trigger('click');
    const lightbox = wrapper.findComponent({ name: 'ImageLightbox' });
    expect(lightbox.props('position')).toEqual({ index: 0, total: 2 });

    (lightbox.props('onNext') as () => void)();
    await nextTick();
    expect(wrapper.findComponent({ name: 'ImageLightbox' }).props('alt')).toBe('tweede.png');
  });

  // ------------------------------------------------------------ one stream --

  it('weaves thread replies into the channel in time order', () => {
    const wrapper = mount(UnreadMessageList, { props: { row: interleavedRow() } });

    // Each thread once, at its oldest unread reply, with its own message above
    // it - ta at a1 (25 min), tb at b1 (20 min).
    expect(
      wrapper.findAll('li[data-post-id]').map((li) => li.attributes('data-post-id')),
    ).toEqual(['p1', 'p2', 'ta', 'a1', 'a2', 'tb', 'b1', 'p3', 'p4']);
  });

  it('draws the thread\'s own message above its replies, as a real message', () => {
    mockChannel(channelData({ messages: [message('p1', 40)], unread_post_ids: [] }));
    mockThreads([
      threadData(
        'ta',
        [{ ...message('ta', 60), is_root: true }, message('a1', 30), message('a2', 20)],
        ['a1', 'a2'],
      ),
    ]);
    const wrapper = mount(UnreadMessageList, {
      props: {
        row: makeRow({
          threads: [
            { id: 'ta' },
          ],
        }),
      },
    });

    const roots = wrapper.findAll('[data-testid="thread-block"] li[data-post-id="ta"]');
    expect(roots).toHaveLength(1);
    // A message, not a one-line preview: author, timestamp and body.
    expect(roots[0]!.find('nldd-avatar').exists()).toBe(true);
    expect(roots[0]!.text()).toContain('Sam Jansen');
    expect(roots[0]!.find('.wg-prose').text()).toContain('bericht ta');
    // Both replies sit under it, in the one block.
    expect(
      wrapper.find('li[data-thread-id="ta"]').findAll('li[data-post-id]').map((li) =>
        li.attributes('data-post-id'),
      ),
    ).toEqual(['ta', 'a1', 'a2']);
  });

  it('gives a thread one block however its replies interleave', () => {
    const wrapper = mount(UnreadMessageList, { props: { row: interleavedRow() } });

    // ta's replies straddle tb's, and it still appears exactly once.
    expect(
      wrapper.findAll('li[data-thread-id]').map((li) => li.attributes('data-thread-id')),
    ).toEqual(['ta', 'tb']);
  });

  /** One thread block: root, one already-read reply, one unread reply. */
  function threadWithHistory() {
    mockChannel(
      channelData({
        messages: [message('p1', 40)],
        unread_post_ids: [],
      }),
    );
    mockThreads([
      threadData(
        'ta',
        [{ ...message('ta', 60), is_root: true }, message('a1', 30), message('a2', 20)],
        ['a2'],
      ),
    ]);
    return makeRow({
      threads: [{ id: 'ta' }],
    });
  }

  it('shows a short run of read replies whole, with "Nieuw" above the first unread one', () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });

    const block = wrapper.find('li[data-thread-id="ta"]');
    expect(block.find('[data-testid="earlier-replies"]').exists()).toBe(false);
    const order = block
      .findAll('li[data-post-id], [data-testid="new-replies"]')
      .map((li) => li.attributes('data-post-id') ?? li.get('nldd-divider').attributes('text'));
    expect(order).toEqual(['ta', 'a1', 'Nieuw', 'a2']);
    expect(block.find('[data-testid="thread-footer-new"]').text()).toBe('1 nieuw');
  });

  /** One thread block: root, five read replies, one unread one. */
  function longThread() {
    mockChannel(channelData({ messages: [message('p1', 40)], unread_post_ids: [] }));
    const read = [60, 55, 50, 45, 42].map((m, i) => message(`h${i + 1}`, m));
    mockThreads([
      threadData(
        'ta',
        [{ ...message('ta', 70), is_root: true }, ...read, message('a2', 20)],
        ['a2'],
      ),
    ]);
    return makeRow({ threads: [{ id: 'ta' }] });
  }

  it('folds a long run of read replies into one line in their place', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: longThread() } });

    const line = wrapper.find('[data-testid="earlier-replies"]');
    expect(line.attributes('text')).toBe('Toon 2 eerdere antwoorden');
    expect(
      wrapper.find('li[data-thread-id="ta"]').findAll('li[data-post-id]').map((li) => li.attributes('data-post-id')),
    ).toEqual(['ta', 'h3', 'h4', 'h5', 'a2']);
    const hooked = useUnreadThreadPosts.mock.calls.length;

    await line.trigger('click');

    // Already in the payload - the thread endpoint answers with the whole
    // thread - so this reveals rather than fetches, and the line goes.
    expect(wrapper.find('li[data-post-id="h1"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="earlier-replies"]').exists()).toBe(false);
    expect(useUnreadThreadPosts).toHaveBeenCalledTimes(hooked);
    // A revealed reply is treated like the root it sits under: same bar, and
    // no inline add-reaction control of its own.
    const revealed = wrapper.find('li[data-post-id="h1"]');
    expect(revealed.find('[data-testid="message-action-reply"]').exists()).toBe(true);
    expect(revealed.find('[aria-label="Voeg reactie toe"]').exists()).toBe(false);
  });

  // The hard requirement of the block. Drawing context may not mark anything
  // read, so neither the thread's own message nor a read reply is ever handed
  // to seen-tracking - not even while it fills the viewport.
  it('never counts the thread root or a read reply as seen', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: longThread() } });
    await wrapper.find('[data-testid="earlier-replies"]').trigger('click');

    expect([...targets.keys()].sort()).toEqual(['a2', 'p1']);
    expect(wrapper.find('li[data-post-id="ta"]').exists()).toBe(true);
    expect(wrapper.find('li[data-post-id="h1"]').exists()).toBe(true);
  });

  it('leaves the thread cursor where it is when only its context was on screen', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });

    await scrollPast('p1');
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    // a1 is older than the thread cursor: a write naming it would drag the
    // cursor back and make read replies unread on every client.
    expect(markThread).not.toHaveBeenCalled();
  });

  it('moves the thread cursor to the unread reply that was seen', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });

    await scrollPast('a2');
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    expect(markThread).toHaveBeenCalledTimes(1);
    expect(markThread.mock.calls[0]![0].timestamp).toBe(Date.parse(message('a2', 20).posted_at));
  });

  // Folding hides the unread replies, which are then never seen: their cursor
  // stays, and the footer still says they are there.
  it('folds a thread with unread replies without reading them', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });

    await wrapper.find('li[data-thread-id="ta"] [data-testid="thread-footer-toggle"]').trigger('click');

    expect(wrapper.find('li[data-post-id="a2"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="thread-footer-new"]').text()).toBe('1 nieuw');
    await scrollPast('p1');
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();
    expect(markThread).not.toHaveBeenCalled();
  });

  // "Tot hier gelezen" for one thread: bounded by the last reply seen in it.
  const threadDone = (w: ReturnType<typeof mount>) =>
    w.find('li[data-thread-id="ta"] [data-testid="thread-done-here"]');

  it('offers "Draadje tot hier gelezen" once a reply in the thread was seen', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });
    expect(threadDone(wrapper).attributes('disabled')).toBeDefined();
    expect(threadDone(wrapper).attributes('text')).toBe('Draadje tot hier gelezen');

    await scrollPast('a2');
    await threadDone(wrapper).trigger('click');
    await flushPromises();

    expect(markThread).toHaveBeenCalledTimes(1);
    expect(markThread.mock.calls[0]![0]).toEqual({
      accountId: 'a1',
      threadId: 'ta',
      channelId: 'c1',
      timestamp: Date.parse(message('a2', 20).posted_at),
    });
    expect(markChannel).not.toHaveBeenCalled();
    expect(markChannelReadAll).not.toHaveBeenCalled();
  });

  // The same promise as the row's button: what was not seen stays unread, and
  // the button says how much.
  it('leaves the replies that were not seen unread, and names them', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: interleavedRow() } });

    await scrollPast('a1');
    expect(threadDone(wrapper).attributes('text')).toBe('Draadje tot hier gelezen - 1 blijft ongelezen');
    await threadDone(wrapper).trigger('click');
    await flushPromises();

    expect(markThread).toHaveBeenCalledTimes(1);
    expect(markThread.mock.calls[0]![0].timestamp).toBe(Date.parse(message('a1', 25).posted_at));
  });

  it('leaves a reply that arrived after loading unread', async () => {
    const row = threadWithHistory();
    const threads = ref({
      threads: [
        threadData(
          'ta',
          [{ ...message('ta', 60), is_root: true }, message('a1', 30), message('a2', 20)],
          ['a2'],
        ),
      ],
      isLoading: false,
      failedCount: 0,
      refetch: vi.fn(async () => {}),
    });
    useUnreadThreadPosts.mockReturnValue(threads);
    // Mattermost answers the write with the newest reply still unread, as it
    // does for a cursor that stops short of it.
    markThread.mockImplementation(async () => {
      threads.value = {
        ...threads.value,
        threads: [
          threadData(
            'ta',
            [
              { ...message('ta', 60), is_root: true },
              message('a1', 30),
              message('a2', 20),
              message('a3', 1),
            ],
            ['a3'],
          ),
        ],
      };
      return { previous_last_viewed_at: 0 };
    });
    const wrapper = mount(UnreadMessageList, { props: { row } });

    await scrollPast('a2');
    await threadDone(wrapper).trigger('click');
    await flushPromises();

    expect(markThread.mock.calls[0]![0].timestamp).toBe(Date.parse(message('a2', 20).posted_at));
    expect(wrapper.find('[data-testid="thread-footer-new"]').text()).toBe('1 nieuw');
    expect(wrapper.find('li[data-post-id="a3"]').attributes('data-unread')).toBe('true');
    expect(threadDone(wrapper).attributes('text')).toBe('Draadje tot hier gelezen - 1 blijft ongelezen');
  });

  // Folded, nothing in it can be seen, so there is nothing to bound a write with.
  it('offers no "Draadje tot hier gelezen" on a folded thread', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });
    await wrapper.find('li[data-thread-id="ta"] [data-testid="thread-footer-toggle"]').trigger('click');

    expect(threadDone(wrapper).exists()).toBe(false);
  });

  it('offers no "Draadje tot hier gelezen" on a thread with nothing new', () => {
    mockChannel(channelData({ messages: [message('p1', 40)], unread_post_ids: [] }));
    mockThreads([
      threadData('ta', [{ ...message('ta', 60), is_root: true }, message('a1', 30)], []),
    ]);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow({ threads: [{ id: 'ta' }] }) } });

    expect(wrapper.find('[data-testid="thread-footer"]').exists()).toBe(true);
    expect(threadDone(wrapper).exists()).toBe(false);
  });

  it('says so when marking a thread read fails', async () => {
    markThread.mockRejectedValue(new Error('502'));
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });

    await scrollPast('a2');
    await threadDone(wrapper).trigger('click');
    await flushPromises();

    expect(vi.mocked(notificationBus.add)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notificationBus.add).mock.calls[0]![0].message).toBe(
      'Bijwerken van het draadje is mislukt.',
    );
  });

  // "Tot hier gelezen" names the same thread; landing after this write with an
  // older plan it would move the cursor back.
  it('holds "Tot hier gelezen" while a thread is being marked read', async () => {
    let resolve: (v: unknown) => void = () => {};
    markThread.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });
    await scrollPast('a2');

    await threadDone(wrapper).trigger('click');
    const done = wrapper.find('[data-testid="done-here"]');
    expect(done.attributes('disabled')).toBeDefined();
    await done.trigger('click');
    await flushPromises();
    expect(markThread).toHaveBeenCalledTimes(1);

    resolve({ previous_last_viewed_at: 0 });
    await flushPromises();
    expect(wrapper.find('[data-testid="done-here"]').attributes('disabled')).toBeUndefined();
  });

  it('keeps a thread you stop following until the next visit', async () => {
    setFollowing.mockResolvedValue({ thread_id: 'ta', following: false });
    const row = threadWithHistory();
    const wrapper = mount(UnreadMessageList, { props: { row } });
    const follow = () => wrapper.find('li[data-thread-id="ta"] [data-testid="thread-footer-follow"]');
    expect(follow().attributes('selected')).toBe('true');

    await follow().trigger('change');
    await flushPromises();
    // The poll drops it from the row; the block stays where it was.
    await wrapper.setProps({ row: { ...row, threads: [] } });

    expect(setFollowing).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'ta', following: false }));
    expect(wrapper.find('li[data-thread-id="ta"]').exists()).toBe(true);
    expect(follow().attributes('selected')).toBeUndefined();
  });

  /** A new message that already has replies: its root is unread in the channel
   *  as well. p1 [ta a1 a2] p2, with p2 posted between the root and a1. */
  function newThreadRow() {
    mockChannel(
      channelData({
        messages: [message('p1', 40), message('ta', 35), message('p2', 30)],
        unread_post_ids: ['ta', 'p2'],
      }),
    );
    mockThreads([
      threadData(
        'ta',
        [{ ...message('ta', 35), is_root: true }, message('a1', 25), message('a2', 15)],
        ['a1', 'a2'],
      ),
    ]);
    return makeRow({ threads: [{ id: 'ta' }] });
  }

  it('draws a new message with replies once, as the head of its thread', () => {
    const wrapper = mount(UnreadMessageList, { props: { row: newThreadRow() } });

    expect(
      wrapper.findAll('li[data-post-id]').map((li) => li.attributes('data-post-id')),
    ).toEqual(['p1', 'ta', 'a1', 'a2', 'p2']);
    const root = wrapper.find('[data-testid="thread-block"] li[data-post-id="ta"]');
    expect(root.attributes('data-unread')).toBe('true');
    expect(root.attributes('data-nav-id')).toBe('ta');
  });

  it('moves the channel cursor past a new thread root once it was seen', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: newThreadRow() } });

    await scrollPast('ta');
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    expect(markChannel).toHaveBeenCalledTimes(1);
    expect(markChannel.mock.calls[0]![0].postId).toBe('p2');
    expect(markThread).not.toHaveBeenCalled();
  });

  // ------------------------------------------------------- the read cursor --

  it('offers no read cursor until something has actually been seen', () => {
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    const button = wrapper.find('[data-testid="done-here"]');
    expect(button.attributes('disabled')).toBeDefined();
    expect(button.attributes('text')).toBe('Tot hier gelezen');
  });

  // The reason this page exists. "Tot hier gelezen" moves a cursor every
  // Mattermost client shares, so it may never reach past what the user saw -
  // not even to the message that arrived a second ago. The cursor names the
  // FIRST UNREAD post (set_post_unread writes LastViewedAt = CreateAt - 1), so
  // the bound is the oldest UNSEEN message, and everything before it is read.
  it('names the oldest unseen post, so nothing past the last seen one is read', async () => {
    const data = channelData();
    mockChannel(data);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await scrollPast('p1');
    await scrollPast('p2');

    // p3 and p4 arrived while the user was away: rendered, never in view.
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    expect(markChannel).toHaveBeenCalledTimes(1);
    const [vars] = markChannel.mock.calls[0]!;
    // p3 is the oldest unseen: p1 and p2 become read, p3 and p4 stay unread.
    expect(vars.postId).toBe('p3');
    expect(vars.postId).not.toBe('p4');
    expect(vars.channelId).toBe('c1');
    expect(vars.accountId).toBe('a1');
  });

  it('shows the button busy until the write has landed, and takes no second click', async () => {
    mockChannel(channelData());
    let finish: () => void = () => {};
    markChannel.mockReturnValueOnce(new Promise<null>((resolve) => (finish = () => resolve(null))));
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });
    await scrollPast('p2');

    const button = wrapper.find('[data-testid="done-here"]');
    await button.trigger('click');
    await flushPromises();
    expect(button.attributes('loading')).toBe('true');

    await button.trigger('click');
    await flushPromises();
    expect(markChannel).toHaveBeenCalledTimes(1);

    finish();
    await flushPromises();
    expect(button.attributes('loading')).toBeUndefined();
  });

  it('hands focus to the next row when this one is read to the end and leaves', async () => {
    // An earlier test can leave focus on an element of its own.
    (document.activeElement as HTMLElement | null)?.blur();
    mockChannel(channelData());
    const list = document.createElement('ul');
    const own = document.createElement('li');
    own.setAttribute('data-card-id', 'r1');
    const next = document.createElement('li');
    next.setAttribute('data-card-id', 'r2');
    next.tabIndex = 0;
    list.append(own, next);
    document.body.append(list);
    // The refetch that follows the write is what drops the row from the page.
    markChannel.mockImplementationOnce(async () => {
      own.remove();
      return null;
    });
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() }, attachTo: own });
    await scrollPast('p2');

    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    expect(document.activeElement).toBe(next);
    wrapper.unmount();
    list.remove();
  });

  // The concept outlives the row, but the row was the only place it showed:
  // without a word it reads as lost.
  describe('a reply being written when the row is read', () => {
    async function readWithComposerOpen(content: boolean) {
      composerContent.value = content;
      vi.mocked(notificationBus.add).mockClear();
      mockChannel(channelData());
      const own = document.createElement('li');
      own.setAttribute('data-card-id', 'r1');
      document.body.append(own);
      markChannel.mockImplementationOnce(async () => {
        own.remove();
        return null;
      });
      const wrapper = mount(UnreadMessageList, { props: { row: makeRow() }, attachTo: own });
      await wrapper.find('li[data-post-id="p1"] [data-testid="message-action-reply"]').trigger('click');
      await scrollPast('p2');
      await wrapper.find('[data-testid="done-here"]').trigger('click');
      await flushPromises();
      wrapper.unmount();
    }

    it('says where the concept went, with a way there', async () => {
      await readWithComposerOpen(true);

      expect(notificationBus.add).toHaveBeenCalledTimes(1);
      const spec = vi.mocked(notificationBus.add).mock.calls[0]![0];
      expect(spec.message).toBe('Je antwoord is bewaard in Concepten.');
      spec.onAction?.();
      expect(routerPush).toHaveBeenCalledWith({ name: 'drafts' });
    });

    it('says nothing when the composer was empty', async () => {
      await readWithComposerOpen(false);

      expect(notificationBus.add).not.toHaveBeenCalled();
    });
  });

  // Which message the composer opened under does not change where the reply
  // lands, so it does not change which thread its concept is kept with.
  it('keeps the concept on the thread root, or on a message outside any thread', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });

    await wrapper
      .find('li[data-post-id="ta"] [data-testid="message-action-reply"]')
      .trigger('click');
    expect(vi.mocked(postReplyTarget).mock.calls.at(-1)?.[0].draft.rootId).toBe('ta');

    mockChannel(channelData());
    const plain = mount(UnreadMessageList, { props: { row: makeRow() } });
    await plain.find('li[data-post-id="p1"] [data-testid="message-action-reply"]').trigger('click');
    expect(vi.mocked(postReplyTarget).mock.calls.at(-1)?.[0].draft).toMatchObject({
      rootId: 'p1',
      channelDisplayName: makeRow().display_name,
    });
  });

  it('goes back to the reply already being written in a thread, not a second composer', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });
    await wrapper.find('li[data-post-id="ta"] [data-testid="message-action-reply"]').trigger('click');
    const opened = vi.mocked(postReplyTarget).mock.calls.length;

    await wrapper.find('li[data-post-id="a2"] [data-testid="message-action-reply"]').trigger('click');

    expect(wrapper.findAll('[data-testid="reply-composer"]')).toHaveLength(1);
    expect(vi.mocked(postReplyTarget).mock.calls.length).toBe(opened);
  });

  it('opens a composer of its own for a message in another thread', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });
    await wrapper.find('li[data-post-id="ta"] [data-testid="message-action-reply"]').trigger('click');

    await wrapper.find('li[data-post-id="p1"] [data-testid="message-action-reply"]').trigger('click');

    expect(wrapper.findAll('[data-testid="reply-composer"]')).toHaveLength(1);
    expect(vi.mocked(postReplyTarget).mock.calls.at(-1)?.[0]).toMatchObject({
      postId: 'p1',
      draft: { rootId: 'p1' },
    });
  });

  // Without Collapsed Reply Threads a reply shows as a channel message; its
  // concept still belongs to the thread it replies in.
  it('keeps the concept of a reply shown in the channel on its thread', async () => {
    mockChannel(channelData({ messages: [{ ...message('p1', 40), root_id: 'tx' }] }));
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await wrapper.find('li[data-post-id="p1"] [data-testid="message-action-reply"]').trigger('click');

    expect(vi.mocked(postReplyTarget).mock.calls.at(-1)?.[0].draft.rootId).toBe('tx');
  });

  // The hard part of one row per channel: one button, several ledgers. Each
  // cursor is bounded by the last item seen in ITS OWN ledger. Bound one by
  // another and a reply leaves the Postvak without ever being marked read in
  // Mattermost - the same silent loss the viewport rule exists to prevent.
  it('moves each cursor to its own last seen item, and no further', async () => {
    const row = interleavedRow();
    const wrapper = mount(UnreadMessageList, { props: { row } });

    // Seen: p1, p2 in the channel, a1 in thread A, b1 in thread B. Never seen:
    // a2, p3, p4 - and a2 is newer than b1, so a global bound would take it.
    for (const id of ['p1', 'p2', 'a1', 'b1']) await scrollPast(id);
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    // The channel names the oldest post it never saw, not the newest seen
    // anything: p3, although a1 and b1 are later in the stream.
    expect(markChannel).toHaveBeenCalledTimes(1);
    expect(markChannel.mock.calls[0]![0].postId).toBe('p3');

    // A thread names the newest reply it saw, inclusively - and thread A stops
    // at a1 even though b1, from the other thread, came after it.
    expect(markThread).toHaveBeenCalledTimes(2);
    const byThread = new Map(
      markThread.mock.calls.map((c: [{ threadId: string; timestamp: number }]) => [
        c[0].threadId,
        c[0].timestamp,
      ]),
    );
    expect(byThread.get('ta')).toBe(Date.parse(message('a1', 25).posted_at));
    expect(byThread.get('tb')).toBe(Date.parse(message('b1', 20).posted_at));
    // a2 was never seen, so it stays unread in Mattermost as well.
    expect(byThread.get('ta')).toBeLessThan(Date.parse(message('a2', 15).posted_at));
  });

  it('leaves a thread cursor alone when none of its replies was seen', async () => {
    const row = interleavedRow();
    const wrapper = mount(UnreadMessageList, { props: { row } });

    for (const id of ['p1', 'p2', 'a1']) await scrollPast(id);
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    expect(markThread).toHaveBeenCalledTimes(1);
    expect(markThread.mock.calls[0]![0].threadId).toBe('ta');
  });

  it('counts what it leaves behind across both ledgers', async () => {
    const row = interleavedRow();
    const wrapper = mount(UnreadMessageList, { props: { row } });

    for (const id of ['p1', 'p2', 'a1']) await scrollPast(id);
    await nextTick();

    // b1, a2, p3 and p4 are unread and unseen.
    expect(wrapper.find('[data-testid="done-here"]').attributes('text')).toBe(
      'Tot hier gelezen - 4 blijven ongelezen',
    );
  });

  it('names only the ledger whose cursor failed', async () => {
    const row = interleavedRow();
    markThread.mockRejectedValue(new Error('502'));
    const wrapper = mount(UnreadMessageList, { props: { row } });

    for (const id of ['p1', 'p2', 'a1', 'b1']) await scrollPast(id);
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    // The channel moved and is not mentioned; the threads did not.
    expect(vi.mocked(notificationBus.add)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notificationBus.add).mock.calls[0]![0].message).toBe(
      'Bijwerken van 2 draadjes is mislukt.',
    );
  });

  // Nothing to undo is offered: the row itself shows what moved.
  it('shows no notification when every cursor moved', async () => {
    const row = interleavedRow();
    const wrapper = mount(UnreadMessageList, { props: { row } });

    for (const id of ['p1', 'p2', 'a1', 'b1']) await scrollPast(id);
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    expect(markChannel).toHaveBeenCalledTimes(1);
    expect(markThread).toHaveBeenCalledTimes(2);
    expect(vi.mocked(notificationBus.add)).not.toHaveBeenCalled();
  });

  it('says so when every cursor failed', async () => {
    markChannel.mockRejectedValue(new Error('502'));
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await scrollPast('p2');
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    expect(vi.mocked(notificationBus.add).mock.calls[0]![0].message).toBe(
      'Bijwerken van het kanaal is mislukt.',
    );
  });

  it('re-fetches before giving up when everything loaded has been seen', async () => {
    const data = channelData();
    const refetch = vi.fn(async () => {
      // A message arrived while the user was reading the last one.
      data.value = {
        ...data.value,
        messages: [...data.value.messages, message('p5', 0)],
        unread_post_ids: [...data.value.unread_post_ids, 'p5'],
      };
      await nextTick();
      return { isError: false, data: data.value };
    });
    mockChannel(data, refetch);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    for (const id of ['p1', 'p2', 'p3', 'p4']) await scrollPast(id);
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    expect(refetch).toHaveBeenCalledTimes(1);
    // The message that arrived in between bounds the write, rather than being
    // swallowed by an unbounded one.
    expect(markChannel.mock.calls[0]![0].postId).toBe('p5');
    expect(markChannelReadAll).not.toHaveBeenCalled();
  });

  it('clears the channel through read-all once the re-fetch confirms nothing unseen', async () => {
    const data = channelData();
    const refetch = vi.fn(async () => ({ isError: false, data: data.value }));
    mockChannel(data, refetch);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    for (const id of ['p1', 'p2', 'p3', 'p4']) await scrollPast(id);
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    // The re-verified everything-seen case: no post can name "past the last
    // one", so the cursor only moves through the read-all endpoint - and it
    // has to move, or the row comes straight back on the next poll.
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(markChannel).not.toHaveBeenCalled();
    expect(markChannelReadAll).toHaveBeenCalledTimes(1);
    expect(markChannelReadAll.mock.calls[0]![0]).toEqual({ accountId: 'a1', channelId: 'c1' });
  });

  // The window stops at `limit_after` (30). A channel with more unread than
  // that loads its 30 oldest and none of the newest, so "everything loaded was
  // seen" says nothing about the rest - and the unbounded write would clear
  // them on every Mattermost client.
  it('never reaches past a full window, even with every loaded message seen', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `w${i + 1}`);
    const data = channelData({
      messages: ids.map((id, i) => message(id, 60 - i)),
      unread_post_ids: ids,
      unread_count: 45,
    });
    mockChannel(data);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow({ unread_count: 45 }) } });

    for (const id of ids) await scrollPast(id);
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    expect(markChannelReadAll).not.toHaveBeenCalled();
    // The newest message loaded bounds the write: it becomes the first unread
    // one again, and everything behind it stays unread.
    expect(markChannel).toHaveBeenCalledTimes(1);
    expect(markChannel.mock.calls[0]![0].postId).toBe('w30');
  });

  it('does not read a failed re-fetch as proof that nothing is left', async () => {
    const data = channelData();
    // refetch() resolves with a result object rather than throwing: on a 502
    // the stale payload survives and proves nothing.
    const refetch = vi.fn(async () => ({ isError: true, data: data.value }));
    mockChannel(data, refetch);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    for (const id of ['p1', 'p2', 'p3', 'p4']) await scrollPast(id);
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    expect(refetch).toHaveBeenCalledTimes(1);
    expect(markChannelReadAll).not.toHaveBeenCalled();
    expect(markChannel.mock.calls[0]![0].postId).toBe('p4');
  });

  // A deleted post keeps Mattermost's count up while no post past the cursor
  // exists, so the window holds only read history and nothing can ever be seen.
  function countOnlyChannel() {
    return channelData({ unread_post_ids: [], unread_count: 1 });
  }

  it('clears a count with no unread post behind it, without waiting for a scroll', async () => {
    const data = countOnlyChannel();
    const refetch = vi.fn(async () => ({ isError: false, data: data.value }));
    mockChannel(data, refetch);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow({ unread_count: 1 }) } });

    const button = wrapper.find('[data-testid="done-here"]');
    expect(button.attributes('disabled')).toBeUndefined();
    await button.trigger('click');
    await flushPromises();

    expect(refetch).toHaveBeenCalledTimes(1);
    expect(markChannel).not.toHaveBeenCalled();
    expect(markChannelReadAll).toHaveBeenCalledTimes(1);
  });

  it('leaves the channel alone when the re-fetch turns up a real unread post', async () => {
    const data = countOnlyChannel();
    const refetch = vi.fn(async () => {
      data.value = {
        ...data.value,
        messages: [...data.value.messages, message('p5', 0)],
        unread_post_ids: ['p5'],
      };
      await nextTick();
      return { isError: false, data: data.value };
    });
    mockChannel(data, refetch);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow({ unread_count: 1 }) } });

    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    expect(markChannelReadAll).not.toHaveBeenCalled();
    expect(markChannel).not.toHaveBeenCalled();
  });

  it('does not clear a count-only channel on a failed re-fetch', async () => {
    const data = countOnlyChannel();
    const refetch = vi.fn(async () => ({ isError: true, data: data.value }));
    mockChannel(data, refetch);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow({ unread_count: 1 }) } });

    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    expect(markChannelReadAll).not.toHaveBeenCalled();
    expect(markChannel).not.toHaveBeenCalled();
  });

  it('names the messages it leaves behind, without a dialog', async () => {
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await scrollPast('p1');
    await scrollPast('p2');

    // p3 and p4 are unread and unseen.
    expect(wrapper.find('[data-testid="done-here"]').attributes('text')).toBe(
      'Tot hier gelezen - 2 blijven ongelezen',
    );
    expect(wrapper.find('nldd-modal-dialog').exists()).toBe(false);
  });

  it('drops the count once every unread message has been seen', async () => {
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    for (const id of ['p1', 'p2', 'p3', 'p4']) await scrollPast(id);

    expect(wrapper.find('[data-testid="done-here"]').attributes('text')).toBe('Tot hier gelezen');
  });

  /** A full page of unread, and read history behind it. */
  function fullWindow() {
    return channelData({
      messages: Array.from({ length: 30 }, (_, i) => message(`q${i}`, 60 - i)),
      unread_post_ids: Array.from({ length: 30 }, (_, i) => `q${i}`),
      has_earlier: true,
    });
  }

  const earlierMessages = (wrapper: ReturnType<typeof mount>) =>
    wrapper.find('[data-testid="earlier-messages"]');

  it('widens the window rather than reimplementing pagination', async () => {
    mockChannel(fullWindow());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    expect(earlierMessages(wrapper).attributes('text')).toBe('Toon eerdere berichten');
    await earlierMessages(wrapper).trigger('click');
    const windowArg = useUnreadChannelPosts.mock.calls.at(-1)![2];
    expect(windowArg.value).toEqual({ before: 20, after: 30 });
  });

  // The label says it is loading; NLDD's `loading` would hide that text behind
  // a spinner. The handler refuses the second click, so the button can stay in
  // the tab order - `disabled` would throw a keyboard user's focus back to the
  // top of the page mid-fetch.
  it('refuses a second click while the wider window is still loading', async () => {
    const data = fullWindow();
    mockChannel(data);
    useUnreadChannelPosts.mockReturnValue({
      data,
      isLoading: ref(false),
      isError: ref(false),
      isFetching: ref(true),
      isPlaceholderData: ref(true),
      refetch: vi.fn(async () => ({ isError: false, data: data.value })),
    });
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });
    const windowArg = useUnreadChannelPosts.mock.calls.at(-1)![2];

    expect(earlierMessages(wrapper).attributes('text')).toBe('Eerdere berichten laden...');
    expect(earlierMessages(wrapper).attributes('loading')).toBeUndefined();
    expect(earlierMessages(wrapper).attributes('disabled')).toBeUndefined();

    await earlierMessages(wrapper).trigger('click');
    await earlierMessages(wrapper).trigger('click');
    expect(windowArg.value).toEqual({ before: 0, after: 30 });
  });

  // "Tot hier gelezen" refetches the same window; that loads nothing more.
  it('says nothing about loading more while the same window refetches', () => {
    const data = fullWindow();
    mockChannel(data);
    useUnreadChannelPosts.mockReturnValue({
      data,
      isLoading: ref(false),
      isError: ref(false),
      isFetching: ref(true),
      isPlaceholderData: ref(false),
      refetch: vi.fn(async () => ({ isError: false, data: data.value })),
    });
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    expect(earlierMessages(wrapper).attributes('text')).toBe('Toon eerdere berichten');
    expect(wrapper.find('[data-testid="auto-load"] nldd-activity-indicator').exists()).toBe(false);
  });

  it('blocks earlier messages while "Tot hier gelezen" is busy, without claiming to load', async () => {
    mockChannel(fullWindow());
    let finish: () => void = () => {};
    markChannel.mockReturnValueOnce(new Promise<null>((resolve) => (finish = () => resolve(null))));
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });
    const windowArg = useUnreadChannelPosts.mock.calls.at(-1)![2];

    await scrollPast('q0');
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();
    expect(earlierMessages(wrapper).attributes('disabled')).toBe('true');
    expect(earlierMessages(wrapper).attributes('text')).toBe('Toon eerdere berichten');
    await earlierMessages(wrapper).trigger('click');
    expect(windowArg.value).toEqual({ before: 0, after: 30 });

    finish();
    await flushPromises();
    expect(earlierMessages(wrapper).attributes('disabled')).toBeUndefined();
  });

  it('does not grow the window while "Tot hier gelezen" is busy', async () => {
    mockChannel(fullWindow());
    let finish: () => void = () => {};
    markChannel.mockReturnValueOnce(new Promise<null>((resolve) => (finish = () => resolve(null))));
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });
    const windowArg = useUnreadChannelPosts.mock.calls.at(-1)![2];

    await scrollPast('q0');
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();
    await scrollToEnd();
    expect(windowArg.value).toEqual({ before: 0, after: 30 });

    finish();
    await flushPromises();
    await scrollToEnd();
    expect(windowArg.value).toEqual({ before: 0, after: 60 });
  });

  it('offers no earlier messages when Mattermost has none', () => {
    mockChannel(channelData({ has_earlier: false }));
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    expect(earlierMessages(wrapper).exists()).toBe(false);
  });

  it('keeps paging back while Mattermost says there is more, and stops when it does not', async () => {
    const data = fullWindow();
    mockChannel(data);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });
    const windowArg = useUnreadChannelPosts.mock.calls.at(-1)![2];

    await earlierMessages(wrapper).trigger('click');
    await earlierMessages(wrapper).trigger('click');
    expect(windowArg.value).toEqual({ before: 40, after: 30 });

    data.value = { ...data.value, has_earlier: false };
    await nextTick();
    expect(earlierMessages(wrapper).exists()).toBe(false);
  });

  it('stops paging back at the window ceiling', async () => {
    mockChannel(fullWindow());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    for (let i = 0; i < 10; i += 1) await earlierMessages(wrapper).trigger('click');
    expect(useUnreadChannelPosts.mock.calls.at(-1)![2].value.before).toBe(200);
    expect(earlierMessages(wrapper).exists()).toBe(false);
  });


  // Revealed history lands above the first unread message. Scrolling through
  // it may not move the channel cursor, backwards or at all.
  it('never bounds the channel write by revealed read history', async () => {
    const data = channelData({
      messages: [message('h1', 90), message('h2', 80), ...channelData().value.messages],
      unread_post_ids: ['p2', 'p3', 'p4'],
    });
    mockChannel(data);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    for (const id of ['h1', 'h2', 'p1']) await scrollPast(id);
    const button = wrapper.find('[data-testid="done-here"]');
    expect(button.attributes('disabled')).toBeDefined();
    await button.trigger('click');
    await flushPromises();
    expect(markChannel).not.toHaveBeenCalled();
    expect(markChannelReadAll).not.toHaveBeenCalled();

    await scrollPast('p2');
    await button.trigger('click');
    await flushPromises();
    expect(markChannel.mock.calls[0]![0].postId).toBe('p3');
  });

  // Those are unread messages: they belong on screen, not behind a button.
  it('loads further unread messages on reaching the end of the window', async () => {
    mockChannel(fullWindow());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });
    const windowArg = useUnreadChannelPosts.mock.calls.at(-1)![2];

    expect(wrapper.findAll('button').some((b) => b.text().includes('Toon latere'))).toBe(false);
    expect(wrapper.find('[data-testid="auto-load"]').exists()).toBe(true);

    await scrollToEnd();
    expect(windowArg.value).toEqual({ before: 0, after: 60 });
  });

  // Eight renders of a full window take ~3s on a loaded machine, close to the
  // 5s default timeout.
  it('stops loading further unread at the window ceiling', async () => {
    const data = channelData({
      messages: Array.from({ length: 200 }, (_, i) => message(`q${i}`, 300 - i)),
      unread_post_ids: Array.from({ length: 200 }, (_, i) => `q${i}`),
    });
    mockChannel(data);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    // 200 unread fills any window, so only the cap can stop the sentinel.
    for (let i = 0; i < 8; i += 1) await scrollToEnd();
    const windowArg = useUnreadChannelPosts.mock.calls.at(-1)![2];
    expect(windowArg.value.after).toBe(200);
    expect(wrapper.find('[data-testid="auto-load"]').exists()).toBe(false);
  }, 20_000);

  it('says so when a thread will not load, rather than dropping it silently', () => {
    mockChannel(channelData());
    mockThreads([], { failedCount: 1 });
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    expect(wrapper.text()).toContain('1 draadje kon niet worden geladen');
  });

  // `r` reaches a message through the same seam a card uses, so the key needs
  // no second binding of its own. It follows the keyboard focus, which is why
  // the runner is registered on focusin rather than on the open row.
  it('answers r on the focused message, and hands the key back when focus leaves', async () => {
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, {
      props: { row: makeRow() },
      attachTo: document.body,
    });
    await flushPromises();

    const message = wrapper.find('li[data-post-id="p2"]');
    expect(message.attributes('tabindex')).toBe('-1');
    (message.element as HTMLElement).focus();
    await nextTick();

    expect(runOpenForReply()).toBe(true);
    await flushPromises();
    expect(wrapper.find('[data-testid="reply-composer"]').exists()).toBe(true);

    (message.element as HTMLElement).dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }),
    );
    await nextTick();
    expect(runOpenForReply()).toBe(false);

    wrapper.unmount();
  });

  it('labels a message\'s reply control with the key that opens the same composer', async () => {
    // A lightbox left by an earlier test would block the dispatcher.
    document.body.replaceChildren();
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, {
      props: { row: makeRow() },
      attachTo: document.body,
    });
    await flushPromises();

    const message = wrapper.find('li[data-post-id="p2"]');
    const hint = message.find('nldd-tooltip:has(> [data-testid="message-action-reply"])').attributes('shortcut');
    expect(hint).toBe('R');
    (message.element as HTMLElement).focus();
    await nextTick();
    const dispatch = createShortcutDispatcher({ router: { push: vi.fn() } as never });
    dispatch(new KeyboardEvent('keydown', { key: hint!.toLowerCase(), cancelable: true }));
    await flushPromises();
    expect(wrapper.find('[data-testid="reply-composer"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('offers a reply control on every message, in the DOM and not behind hover', () => {
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    expect(wrapper.findAll('[data-testid="message-action-reply"]')).toHaveLength(4);
    // Present in the markup at rest: hover only changes its opacity, so it
    // stays in the accessibility tree and in the tab order.
    const bar = wrapper.find('li[data-post-id="p1"] .wg-message-actions');
    expect(bar.exists()).toBe(true);
    expect(bar.find('[data-testid="message-action-reply"]').attributes('accessible-label')).toBe(
      'Antwoord op het bericht van Sam Jansen, 40 min geleden R',
    );
  });

  // R only works on a message the stream tracks, so read history names no key.
  it('names the reply key to a screen reader only where R opens the composer', () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });
    const reply = (postId: string) =>
      wrapper.find(`li[data-post-id="${postId}"] [data-testid="message-action-reply"]`);

    expect(reply('a2').attributes('accessible-label')).toMatch(/^Antwoord op het bericht van .+ R$/);
    expect(reply('a1').attributes('accessible-label')).toMatch(/^Antwoord op het bericht van .+geleden$/);
  });

  // The thread's own message is a message like the others: it is answered and
  // reacted to from the same floating bar, not from a control of its own.
  it("gives the thread's own message the same action bar as its replies", () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });

    const root = wrapper.find('li[data-post-id="ta"]');
    const bar = root.find('.wg-message-actions');
    expect(bar.exists()).toBe(true);
    expect(bar.find('[data-testid="message-action-react"]').exists()).toBe(true);
    expect(bar.find('[data-testid="message-action-reply"]').exists()).toBe(true);
    expect(bar.find('[data-testid="message-action-more"]').exists()).toBe(true);
    // MessageItem's own inline add-reaction button would be a second emoji
    // control, in a different place from every other message's.
    expect(root.find('[aria-label="Voeg reactie toe"]').exists()).toBe(false);
  });

  it("keeps the reactions the thread's own message already carries", () => {
    mockChannel(
      channelData({ messages: [message('p1', 40)], unread_post_ids: [] }),
    );
    mockThreads([
      threadData(
        'ta',
        [
          {
            ...message('ta', 60),
            is_root: true,
            reactions: [{ emoji: 'tada', count: 2, mine: false, reactors: [] }],
          },
          message('a1', 20),
        ],
        ['a1'],
      ),
    ]);
    const wrapper = mount(UnreadMessageList, {
      props: {
        row: makeRow({
          threads: [
            { id: 'ta' },
          ],
        }),
      },
    });

    expect(wrapper.find('li[data-post-id="ta"] [aria-label="tada 2"]').exists()).toBe(true);
  });

  // Answering the thread's own message is answering the thread, so the composer
  // has to carry the thread id - it is what the send invalidates on.
  it("answers the thread when the thread's own message is answered", async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });

    await wrapper
      .find('li[data-post-id="ta"] [data-testid="message-action-reply"]')
      .trigger('click');

    expect(wrapper.findComponent({ name: 'ReplyComposer' }).exists()).toBe(true);
    expect(vi.mocked(postReplyTarget).mock.calls.at(-1)?.[0]).toMatchObject({
      postId: 'ta',
      threadId: 'ta',
    });
  });

  it("writes a reaction on the thread's own message through its own bar", async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });

    await wrapper
      .find('li[data-post-id="ta"] [data-testid="message-action-react"]')
      .trigger('click');
    await wrapper.find('li[data-post-id="ta"] [data-testid="pick-plus-one"]').trigger('click');
    await nextTick();

    expect(addReaction).toHaveBeenCalledTimes(1);
    expect(addReaction.mock.calls[0]?.[0]).toMatchObject({ postId: 'ta', emoji: '+1' });
  });

  // p1..p4 in the fixture all come from "Sam Jansen": author alone cannot
  // tell their controls apart, so the timestamp has to do that work.
  it('gives same-author messages different accessible names, by timestamp', () => {
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    const names = ['p1', 'p2', 'p3', 'p4'].map((id) =>
      wrapper
        .find(`li[data-post-id="${id}"] [data-testid="message-action-reply"]`)
        .attributes('accessible-label'),
    );

    expect(new Set(names).size).toBe(names.length);
  });

  it('opens one composer at a time, under the message it answers', async () => {
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    /** The composer is the list item straight after the message it answers. */
    const followsMessage = (postId: string): boolean =>
      wrapper
        .find(`li[data-post-id="${postId}"]`)
        .element.nextElementSibling?.querySelector('[data-testid="reply-composer"]') != null;

    await wrapper.find('li[data-post-id="p2"] [data-testid="message-action-reply"]').trigger('click');
    expect(wrapper.findAll('[data-testid="reply-composer"]')).toHaveLength(1);
    expect(followsMessage('p2')).toBe(true);

    await wrapper.find('li[data-post-id="p3"] [data-testid="message-action-reply"]').trigger('click');
    expect(wrapper.findAll('[data-testid="reply-composer"]')).toHaveLength(1);
    expect(followsMessage('p3')).toBe(true);
  });

  it('closes the composer again when its own trigger is pressed', async () => {
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await wrapper.find('li[data-post-id="p2"] [data-testid="message-action-reply"]').trigger('click');
    await wrapper.find('li[data-post-id="p2"] [data-testid="message-action-reply"]').trigger('click');
    expect(wrapper.find('[data-testid="reply-composer"]').exists()).toBe(false);
  });

  // Reacting is the triage gesture that must leave nothing behind: it goes to
  // the account-scoped endpoint, never to the card-scoped one, which would
  // need a card and therefore make one.
  it('reacts through the account-scoped route, with the row that was expanded', async () => {
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await wrapper.find('li[data-post-id="p2"] [data-testid="message-action-react"]').trigger('click');
    await wrapper.find('li[data-post-id="p2"] [data-testid="pick-plus-one"]').trigger('click');
    await nextTick();

    expect(addReaction).toHaveBeenCalledTimes(1);
    expect(addReaction.mock.calls[0]?.[0]).toEqual({
      accountId: 'a1',
      channelId: 'c1',
      postId: 'p2',
      emoji: '+1',
    });
    expect(addCardReaction).not.toHaveBeenCalled();
    expect(removeCardReaction).not.toHaveBeenCalled();
  });

  it('shows the new reaction straight away, on the message it was made on', async () => {
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await wrapper.find('li[data-post-id="p2"] [data-testid="message-action-react"]').trigger('click');
    await wrapper.find('li[data-post-id="p2"] [data-testid="pick-plus-one"]').trigger('click');
    await nextTick();

    const badge = wrapper.find('li[data-post-id="p2"] [aria-label="+1 1"]');
    expect(badge.exists()).toBe(true);
    expect(badge.attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('li[data-post-id="p3"] [aria-label="+1 1"]').exists()).toBe(false);
    // Perceivable without sight: the badge alone changes silently. Every
    // message carries a bar of its own now, so the region is scoped to the one
    // the reaction was made on.
    expect(wrapper.find('li[data-post-id="p2"] [role="status"]').text()).toContain(
      'Reactie +1 toegevoegd',
    );
  });

  it('takes the reaction back off again when the write fails', async () => {
    addReaction.mockImplementation(
      (_vars: unknown, opts: { onError?: () => void }) => opts.onError?.(),
    );
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await wrapper.find('li[data-post-id="p2"] [data-testid="message-action-react"]').trigger('click');
    await wrapper.find('li[data-post-id="p2"] [data-testid="pick-plus-one"]').trigger('click');
    await nextTick();

    expect(wrapper.find('li[data-post-id="p2"] [aria-label="+1 1"]').exists()).toBe(false);
    expect(vi.mocked(notificationBus.add)).toHaveBeenCalled();
  });

  it('toggles an existing reaction of mine back off through the same row', async () => {
    const data = channelData();
    data.value.messages[1]!.reactions = [{ emoji: '+1', count: 1, mine: true, reactors: [] }];
    mockChannel(data);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await wrapper.find('li[data-post-id="p2"] [aria-label="+1 1"]').trigger('click');

    expect(removeReaction).toHaveBeenCalledTimes(1);
    expect(removeReaction.mock.calls[0]?.[0]).toMatchObject({ postId: 'p2', emoji: '+1' });
  });

  it('says so when the fetch fails, instead of skeletoning forever', () => {
    useUnreadChannelPosts.mockReturnValue({
      data: ref(undefined),
      isLoading: ref(false),
      isError: ref(true),
      isFetching: ref(false),
    isPlaceholderData: ref(false),
    });
    mockThreads([]);

    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });
    expect(wrapper.text()).toContain('Berichten laden is mislukt');
    expect(wrapper.find('[data-testid="skeleton"]').exists()).toBe(false);
  });
});

describe('UnreadMessageList - a thread you do not follow', () => {
  /** p3 roots a thread with two replies nobody made you follow. */
  function unfollowedRow(overrides: Partial<UnreadPostsResponse> = {}) {
    const root = {
      ...message('p3', 20),
      reply_count: 2,
      last_reply_at: new Date(NOW - 5 * 60_000).toISOString(),
      is_following: false,
    };
    const data = channelData({
      messages: [message('p1', 40), message('p2', 30), root],
      unread_post_ids: ['p2', 'p3'],
      collapsed_threads: true,
      ...overrides,
    });
    mockChannel(data);
    return data;
  }

  /** What the mutation's refetch brings back: the window with the new state. */
  function refetchedFollowing(data: ReturnType<typeof channelData>, following: boolean) {
    return async () => {
      data.value = {
        ...data.value,
        messages: data.value.messages.map((m) =>
          m.post_id === 'p3' ? { ...m, is_following: following } : m,
        ),
      };
      return { thread_id: 'p3', following };
    };
  }

  const REPLIES = threadData(
    'p3',
    [{ ...message('p3', 20), is_root: true }, message('r1', 15), message('r2', 5)],
    [],
  );

  /** One query per thread id, as the real hook serves both of the row's calls. */
  function mockThreadsByIds(
    all: ThreadPostsResponse[],
    state: { pending?: string[]; failed?: string[] } = {},
  ) {
    const refetch = vi.fn(async () => {});
    const calls: string[][] = [];
    useUnreadThreadPosts.mockImplementation(
      (_acc: unknown, _ch: unknown, ids: MaybeRefOrGetter<string[]>) =>
        computed(() => {
          const wanted = toValue(ids);
          calls.push([...wanted]);
          const failed = new Set((state.failed ?? []).filter((id) => wanted.includes(id)));
          const pending = new Set((state.pending ?? []).filter((id) => wanted.includes(id)));
          return {
            threads: all.filter(
              (t) => wanted.includes(t.thread_id) && !failed.has(t.thread_id) && !pending.has(t.thread_id),
            ),
            isLoading: pending.size > 0,
            failedCount: failed.size,
            pendingIds: pending,
            failedIds: failed,
            refetch,
          };
        }),
    );
    return { refetch, calls };
  }

  it('offers the replies, the last reply and following under the root', () => {
    unfollowedRow();
    mockThreadsByIds([REPLIES]);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    const footers = wrapper.findAll('[data-testid="thread-footer"]');
    expect(footers).toHaveLength(1);
    const footer = footers[0]!;
    expect(footer.find('[data-testid="thread-footer-toggle"]').attributes('text')).toBe('Toon 2 antwoorden');
    expect(footer.find('[data-testid="thread-footer-toggle"]').attributes('start-icon')).toBe('chevron-down-small');
    expect(footer.find('[data-testid="thread-footer-toggle"]').attributes('expanded')).toBeUndefined();
    expect(footer.text()).toContain('Laatste antwoord 5 min geleden');
    const follow = footer.find('[data-testid="thread-footer-follow"]');
    expect(follow.attributes('selected')).toBeUndefined();
    expect(follow.attributes('accessible-label')).toBe('Antwoorden volgen, van Sam Jansen');
    // Right under its own message, not somewhere else in the run.
    const root = wrapper.find('li[data-post-id="p3"]').element;
    expect(root.nextElementSibling?.contains(footer.element)).toBe(true);
    // Nothing is fetched until it is asked for.
    expect(wrapper.find('li[data-post-id="r1"]').exists()).toBe(false);
  });

  it('draws no footer without Collapsed Reply Threads: the replies are in the window then', () => {
    unfollowedRow({ collapsed_threads: false });
    mockThreadsByIds([REPLIES]);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    expect(wrapper.find('[data-testid="thread-footer"]').exists()).toBe(false);
  });

  // One block whichever way the thread arrived: a listed thread gets the same
  // footer, once, and no second one from its channel message.
  it('draws one footer for a thread the row already carries as a block', () => {
    unfollowedRow();
    mockThreadsByIds([threadData('p3', REPLIES.messages, ['r2'])]);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow({ threads: [{ id: 'p3' }] }) } });

    const footers = wrapper.findAll('[data-testid="thread-footer"]');
    expect(footers).toHaveLength(1);
    expect(footers[0]!.find('[data-testid="thread-footer-new"]').text()).toBe('1 nieuw');
    expect(footers[0]!.find('[data-testid="thread-footer-follow"]').attributes('selected')).toBe('true');
  });

  // Paging back into read history is not asking for every thread in it you
  // once answered: only a new message's thread stands open by itself.
  it('leaves a followed thread folded when its own message is read history', () => {
    unfollowedRow({
      messages: [{ ...message('p3', 20), reply_count: 2, is_following: true }, message('p1', 10)],
      unread_post_ids: ['p1'],
    });
    const { calls } = mockThreadsByIds([REPLIES]);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    expect(wrapper.find('[data-testid="thread-footer-toggle"]').attributes('text')).toBe('Toon 2 antwoorden');
    expect(calls.every((ids) => !ids.includes('p3'))).toBe(true);
  });

  it('resolves the @-mentions in the replies it opens', async () => {
    unfollowedRow();
    const r1 = { ...REPLIES.messages.find((m) => m.post_id === 'r1')!, message: 'dank @bob' };
    mockThreadsByIds([threadData('p3', [REPLIES.messages[0]!, r1], [])]);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });
    const names = () => toValue(useResolvedMentions.mock.calls.at(-1)![2] as MaybeRefOrGetter<string[]>);
    expect(names()).toEqual([]);

    await wrapper.find('[data-testid="thread-footer-toggle"]').trigger('click');
    expect(names()).toEqual(['bob']);
  });

  it('opens the replies as context that cannot move a cursor, and folds them again', async () => {
    unfollowedRow();
    const { calls } = mockThreadsByIds([REPLIES]);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await wrapper.find('[data-testid="thread-footer-toggle"]').trigger('click');

    expect(calls.at(-1)).toEqual(['p3']);
    const toggle = wrapper.find('[data-testid="thread-footer-toggle"]');
    expect(toggle.attributes('text')).toBe('Verberg antwoorden');
    expect(toggle.attributes('expanded')).toBe('true');
    expect(toggle.attributes('start-icon')).toBe('chevron-up-small');
    const reply = wrapper.find('li[data-post-id="r1"]');
    expect(reply.exists()).toBe(true);
    expect(reply.attributes('data-nav-id')).toBeUndefined();
    expect(targets.has('r1')).toBe(false);

    await toggle.trigger('click');
    expect(wrapper.find('li[data-post-id="r1"]').exists()).toBe(false);
  });

  it('says it is loading, and turns into a retry when the thread will not load', async () => {
    unfollowedRow();
    mockThreadsByIds([REPLIES], { pending: ['p3'] });
    const loading = mount(UnreadMessageList, { props: { row: makeRow() } });
    await loading.find('[data-testid="thread-footer-toggle"]').trigger('click');
    expect(loading.find('[data-testid="thread-footer-toggle"]').attributes('text')).toBe('Antwoorden laden...');

    const { refetch } = mockThreadsByIds([REPLIES], { failed: ['p3'] });
    const failed = mount(UnreadMessageList, { props: { row: makeRow() } });
    await failed.find('[data-testid="thread-footer-toggle"]').trigger('click');
    const toggle = failed.find('[data-testid="thread-footer-toggle"]');
    expect(toggle.attributes('text')).toBe('Opnieuw proberen');
    expect(toggle.attributes('expanded')).toBeUndefined();

    await toggle.trigger('click');
    expect(refetch).toHaveBeenCalled();
    // Still open: a retry that folds would make recovering a two-click affair.
    expect(failed.find('[data-testid="thread-footer-toggle"]').attributes('text')).toBe('Opnieuw proberen');
  });

  it('answers the thread when one of its opened replies is answered', async () => {
    unfollowedRow();
    mockThreadsByIds([REPLIES]);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });
    await wrapper.find('[data-testid="thread-footer-toggle"]').trigger('click');

    await wrapper
      .find('li[data-post-id="r2"] [data-testid="message-action-reply"]')
      .trigger('click');

    expect(vi.mocked(postReplyTarget).mock.calls.at(-1)?.[0]).toMatchObject({
      postId: 'r2',
      threadId: 'p3',
    });
  });

  it('follows the thread, showing it at once', async () => {
    unfollowedRow();
    mockThreadsByIds([REPLIES]);
    setFollowing.mockReturnValue(new Promise(() => {}));
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    const follow = wrapper.find('[data-testid="thread-footer-follow"]');
    await follow.trigger('change');

    expect(setFollowing).toHaveBeenCalledWith({
      accountId: 'a1',
      channelId: 'c1',
      threadId: 'p3',
      following: true,
    });
    expect(wrapper.find('[data-testid="thread-footer-follow"]').attributes('selected')).toBe('true');
    // A second click while the first is in flight writes nothing.
    await wrapper.find('[data-testid="thread-footer-follow"]').trigger('change');
    expect(setFollowing).toHaveBeenCalledTimes(1);
  });

  it('says a failed follow failed and puts the button back', async () => {
    unfollowedRow();
    mockThreadsByIds([REPLIES]);
    setFollowing.mockRejectedValue(new Error('nope'));
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    const follow = wrapper.find('[data-testid="thread-footer-follow"]');
    await follow.trigger('change');
    await flushPromises();

    expect(vi.mocked(notificationBus.add).mock.calls[0]![0].message).toBe('Antwoorden volgen is mislukt.');
    expect(wrapper.find('[data-testid="thread-footer-follow"]').attributes('selected')).toBeUndefined();
  });

  it('unfollows a thread the window says you follow', async () => {
    const data = unfollowedRow({
      messages: [message('p1', 40), { ...message('p3', 20), reply_count: 1, is_following: true }],
      unread_post_ids: ['p3'],
    });
    mockThreadsByIds([]);
    setFollowing.mockImplementation(refetchedFollowing(data, false));
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    const follow = wrapper.find('[data-testid="thread-footer-follow"]');
    expect(follow.attributes('selected')).toBe('true');
    await follow.trigger('change');
    await flushPromises();

    expect(setFollowing).toHaveBeenCalledWith(expect.objectContaining({ following: false }));
  });

  // Followed in Mattermost already - by replying, say - is the same signal.
  it('opens a thread you follow on its own, as context', () => {
    unfollowedRow({
      messages: [message('p1', 40), { ...message('p3', 20), reply_count: 2, is_following: true }],
      unread_post_ids: ['p3'],
    });
    const { calls } = mockThreadsByIds([REPLIES]);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    expect(calls.at(-1)).toEqual(['p3']);
    expect(wrapper.find('[data-testid="thread-footer-toggle"]').attributes('text')).toBe('Verberg antwoorden');
    expect(wrapper.find('li[data-post-id="r1"]').exists()).toBe(true);
    expect(targets.has('r1')).toBe(false);
  });

  // Opening is the button beside it; one click doing both is two actions.
  it('leaves the replies as they were when you follow them', async () => {
    const data = unfollowedRow();
    mockThreadsByIds([REPLIES]);
    setFollowing.mockImplementation(refetchedFollowing(data, true));
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await wrapper.find('[data-testid="thread-footer-follow"]').trigger('change');
    await flushPromises();

    expect(wrapper.find('[data-testid="thread-footer-follow"]').attributes('selected')).toBe('true');
    expect(wrapper.find('li[data-post-id="r1"]').exists()).toBe(false);
  });

  it('leaves an open thread open when you stop following it', async () => {
    const data = unfollowedRow({
      messages: [message('p1', 40), { ...message('p3', 20), reply_count: 2, is_following: true }],
      unread_post_ids: ['p3'],
    });
    mockThreadsByIds([REPLIES]);
    setFollowing.mockImplementation(refetchedFollowing(data, false));
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await wrapper.find('[data-testid="thread-footer-follow"]').trigger('change');
    await flushPromises();

    expect(wrapper.find('li[data-post-id="r1"]').exists()).toBe(true);
  });

  it('draws an open thread as one block, and a folded one as a plain message', async () => {
    unfollowedRow();
    mockThreadsByIds([REPLIES]);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });
    const block = () => wrapper.find('[data-testid="thread-block"]');
    const folded = block().classes().join(' ');
    const root = block().find('li[data-post-id="p3"]').element;

    await wrapper.find('[data-testid="thread-footer-toggle"]').trigger('click');

    // Root, footer and replies share the block, and the root is not remounted.
    expect(block().classes().join(' ')).not.toBe(folded);
    expect(block().classes().some((c) => c.includes('threadOpen'))).toBe(true);
    expect(block().find('li[data-post-id="r1"]').exists()).toBe(true);
    expect(block().find('li[data-post-id="p3"]').element).toBe(root);
  });

  it('keeps a followed thread folded once you fold it', async () => {
    unfollowedRow({
      messages: [message('p1', 40), { ...message('p3', 20), reply_count: 2, is_following: true }],
      unread_post_ids: ['p3'],
    });
    mockThreadsByIds([REPLIES]);
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    await wrapper.find('[data-testid="thread-footer-toggle"]').trigger('click');

    expect(wrapper.find('[data-testid="thread-footer-toggle"]').attributes('text')).toBe('Toon 2 antwoorden');
    expect(wrapper.find('li[data-post-id="r1"]').exists()).toBe(false);
  });
});
