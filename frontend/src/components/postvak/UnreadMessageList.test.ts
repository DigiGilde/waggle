import { nextTick, ref } from 'vue';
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
vi.mock('../composer/ReplyComposer.vue', () => ({
  default: {
    name: 'ReplyComposer',
    props: { target: { type: Object, required: true } },
    methods: { focus() {} },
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
vi.mock('../notifications', () => ({ notificationBus: { add: vi.fn() } }));

import { notificationBus } from '../notifications';
import { _resetMentionCache } from '../../lib/mentionCache';

import { postReplyTarget } from '../composer/replyTarget';
import { runOpenForReply } from '../../lib/cardActionBridge';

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
    expect(first.text()).toContain('notulen.pdf');
    // The file proxy is scoped to the linked account, so the row's own id has
    // to reach the URL - without it the fetch is a 404.
    expect(first.find('a[href="/api/mm/file/f-1?account_id=a1"]').exists()).toBe(true);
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

    const roots = wrapper.findAll('[data-testid="thread-root"]');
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

  it('offers the replies between the root and the first unread one, folded away', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });

    const fold = wrapper.find('[data-testid="earlier-replies"]');
    expect(fold.attributes('text')).toBe('Toon 1 eerdere antwoord');
    expect(wrapper.find('li[data-post-id="a1"]').exists()).toBe(false);

    await fold.trigger('click');

    // Already in the payload - the thread endpoint answers with the whole
    // thread - so opening it reveals rather than fetches.
    expect(wrapper.find('li[data-post-id="a1"]').exists()).toBe(true);
    expect(useUnreadThreadPosts).toHaveBeenCalledTimes(1);
  });

  // Read history the reader asked to see: hiding it again is not on offer, so
  // the control leaves with the click.
  it('takes the reveal control away once the earlier replies are shown', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });

    // Upward, because that is where the replies appear.
    expect(wrapper.find('[data-testid="earlier-replies"]').attributes('start-icon')).toBe(
      'chevron-up-small',
    );

    await wrapper.find('[data-testid="earlier-replies"]').trigger('click');

    expect(wrapper.find('[data-testid="earlier-replies"]').exists()).toBe(false);
    // A revealed reply is treated like the root it sits under: same bar, and
    // no inline add-reaction control of its own.
    const revealed = wrapper.find('li[data-post-id="a1"]');
    expect(revealed.find('[data-testid="message-action-reply"]').exists()).toBe(true);
    expect(revealed.find('[aria-label="Voeg reactie toe"]').exists()).toBe(false);
  });

  // The hard requirement of the block. Drawing context may not mark anything
  // read, so neither the thread's own message nor a revealed earlier reply is
  // ever handed to seen-tracking - not even while it fills the viewport.
  it('never counts the thread root or an earlier reply as seen', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });
    await wrapper.find('[data-testid="earlier-replies"]').trigger('click');

    expect([...targets.keys()].sort()).toEqual(['a2', 'p1']);
    // Both are on screen, and neither is observed.
    expect(wrapper.find('li[data-post-id="ta"]').exists()).toBe(true);
    expect(wrapper.find('li[data-post-id="a1"]').exists()).toBe(true);
  });

  it('leaves the thread cursor where it is when only its context was on screen', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });
    await wrapper.find('[data-testid="earlier-replies"]').trigger('click');

    await scrollPast('p1');
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    // a1 is older than the thread cursor: a write naming it would drag the
    // cursor back and make read replies unread on every client.
    expect(markThread).not.toHaveBeenCalled();
  });

  it('moves the thread cursor to the unread reply that was seen', async () => {
    const wrapper = mount(UnreadMessageList, { props: { row: threadWithHistory() } });
    await wrapper.find('[data-testid="earlier-replies"]').trigger('click');

    await scrollPast('a2');
    await wrapper.find('[data-testid="done-here"]').trigger('click');
    await flushPromises();

    expect(markThread).toHaveBeenCalledTimes(1);
    expect(markThread.mock.calls[0]![0].timestamp).toBe(Date.parse(message('a2', 20).posted_at));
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
    const root = wrapper.find('[data-testid="thread-root"] li[data-post-id="ta"]');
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

  // Same control, same caret, as a thread block's earlier replies.
  it('draws the channel and thread history controls as one pattern', () => {
    mockChannel(channelData({ has_earlier: true }));
    mockThreads([
      threadData(
        'ta',
        [{ ...message('ta', 60), is_root: true }, message('a1', 50), message('a2', 5)],
        ['a2'],
      ),
    ]);
    const wrapper = mount(UnreadMessageList, {
      props: {
        row: makeRow({
          threads: [{ id: 'ta' }],
        }),
      },
    });

    const channel = earlierMessages(wrapper);
    const thread = wrapper.find('[data-testid="earlier-replies"]');
    // The design system's own button, not a styled one of ours: same element,
    // same variant, same caret on both.
    expect(channel.element.tagName).toBe('NLDD-BUTTON');
    expect(thread.element.tagName).toBe('NLDD-BUTTON');
    expect(channel.attributes('variant')).toBe(thread.attributes('variant'));
    expect(channel.attributes('start-icon')).toBe('chevron-up-small');
    expect(thread.attributes('start-icon')).toBe('chevron-up-small');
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

  it('offers a reply control on every message, in the DOM and not behind hover', () => {
    mockChannel(channelData());
    const wrapper = mount(UnreadMessageList, { props: { row: makeRow() } });

    expect(wrapper.findAll('[data-testid="message-action-reply"]')).toHaveLength(4);
    // Present in the markup at rest: hover only changes its opacity, so it
    // stays in the accessibility tree and in the tab order.
    const bar = wrapper.find('li[data-post-id="p1"] .wg-message-actions');
    expect(bar.exists()).toBe(true);
    expect(bar.find('[data-testid="message-action-reply"]').attributes('accessible-label')).toBe(
      'Antwoord op het bericht van Sam Jansen, 40 min geleden',
    );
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
