// What the Postvak target actually sends when the schedule panel's
// "Houd tegen als het gesprek verandert" is ticked. The panel only draws that box
// when the target says it can honour it, so both halves are asserted here:
// the option is on, and the flag survives the trip to the request body.
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount, flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';

import {
  channelMessageTarget,
  CONVERSATION_SCHEDULE,
  postReplyTarget,
  SCHEDULE_ONLY,
  useChannelTypeahead,
  type ReplyDraftStore,
  type ReplyScheduleArgs,
  type ReplySender,
} from './replyTarget';
import { postvakReplyKey } from '../../lib/delayedDiscard';
import { ApiError, api } from '../../api/client';

vi.mock('../../api/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  ApiError: class extends Error {
    status: number;
    constructor(status: number, _body: unknown, message: string) {
      super(message);
      this.status = status;
    }
  },
}));
vi.mock('../../lib/cleanupNotification', () => ({ scheduleCleanupNotification: vi.fn() }));

const post = vi.mocked(api.post);

const ARGS: ReplyScheduleArgs = {
  message: 'straks',
  fileRefs: [],
  idempotencyKey: 'idem-key-test',
  destination: 'thread',
  scheduledAt: '2026-08-20T09:00:00Z',
  abortOnThreadChange: true,
  markDoneOnSend: false,
};

function target(draftId?: string, threadOnly?: boolean) {
  return postReplyTarget({
    accountId: 'acc-1',
    channelId: 'chan-1',
    postId: 'post-1',
    authorName: 'Noor',
    channelTarget: { kind: 'channel', name: 'algemeen' },
    draftId,
    threadOnly,
    draft: {
      rootId: 'root-1',
      channelType: 'O',
      channelDisplayName: 'Algemeen',
      teamDisplayName: 'Dev',
    },
  });
}

async function schedule(args: ReplyScheduleArgs): Promise<void> {
  const Harness = defineComponent({
    setup() {
      const sender = target().useSender();
      return () => h('button', { onClick: () => void sender.schedule(args) });
    },
  });
  const wrapper = mount(Harness, { global: { plugins: [VueQueryPlugin] } });
  await wrapper.find('button').trigger('click');
  await flushPromises();
}

function bodyOf(url: string): Record<string, unknown> {
  const call = post.mock.calls.find((c) => c[0] === url);
  expect(call, `no POST to ${url}`).toBeDefined();
  return call![1] as Record<string, unknown>;
}

describe('postReplyTarget', () => {
  beforeEach(() => {
    post.mockReset();
    post.mockResolvedValue({});
  });

  it('offers the abort option: the thread it answers is the baseline', () => {
    expect(target().options.abortOnThreadChange).toBe(true);
  });

  it('offers the channel as a destination too, unless told to stay in the thread', () => {
    expect(target().options.destination).toBe(true);
    expect(target(undefined, true).options).toEqual({
      ...target().options,
      destination: false,
    });
  });

  it('carries the abort flag into the scheduled reply', async () => {
    await schedule(ARGS);

    expect(bodyOf('/api/mm/reply/scheduled').abort_on_thread_change).toBe(true);
  });

  it('leaves it off when the box is not ticked', async () => {
    await schedule({ ...ARGS, abortOnThreadChange: false });

    expect(bodyOf('/api/mm/reply/scheduled').abort_on_thread_change).toBe(false);
  });

  it('sends a channel-destined post down the new-message route instead', async () => {
    await schedule({ ...ARGS, destination: 'channel' });

    expect(post.mock.calls.map((c) => c[0])).toEqual(['/api/scheduled-posts']);
    expect(bodyOf('/api/scheduled-posts')).toMatchObject({
      account_id: 'acc-1',
      channel_id: 'chan-1',
      content: 'straks',
      scheduled_at: ARGS.scheduledAt,
      idempotency_key: ARGS.idempotencyKey,
    });
    // The server watches a direct or group message beside the thread too.
    expect(bodyOf('/api/scheduled-posts').abort_on_thread_change).toBe(true);
  });
});

// A Postvak reply used to live in localStorage only, so marking its message
// read took the concept out of reach. It is now a concept of its own on the
// server, addressed by id; a thread may hold several.
describe('the concept of a Postvak reply', () => {
  const get = vi.mocked(api.get);
  const post = vi.mocked(api.post);
  const put = vi.mocked(api.put);
  const del = vi.mocked(api.delete);
  const LIST = '/api/mm/reply-drafts?account_id=acc-1&root_id=root-1';
  const saved = (id: string, content = '') => ({ id, content, files: [], updated_at: 'x' });

  beforeEach(() => {
    vi.useRealTimers();
    for (const m of [get, post, put, del]) m.mockReset();
    get.mockResolvedValue({ items: [] });
    // As the server does: the saved concept comes back with its text.
    post.mockImplementation(async (_url: string, body: unknown) =>
      saved('d-new', (body as { content: string }).content),
    );
    put.mockImplementation(async (url: string, body: unknown) =>
      saved(url.split('/').pop()!, (body as { content: string }).content),
    );
    del.mockResolvedValue(undefined);
  });

  function mountStore(draftId?: string, queryClient = new QueryClient()) {
    const text = ref('');
    let store!: ReplyDraftStore;
    const Harness = defineComponent({
      setup() {
        store = target(draftId).useDraftStore({
          text,
          fileRefs: ref([]),
          onTextLoaded: (c) => (text.value = c),
          onFilesLoaded: () => {},
        });
        return () => null;
      },
    });
    const wrapper = mount(Harness, {
      global: { plugins: [[VueQueryPlugin, { queryClient }]] },
    });
    return { wrapper, store: () => store, text };
  }

  async function type(text: { value: string }, value: string) {
    text.value = value;
    await flushPromises();
    vi.advanceTimersByTime(600);
    await flushPromises();
  }

  it('is keyed by its thread, the same key Concepten uses', () => {
    expect(target().key).toBe(postvakReplyKey('acc-1', 'root-1'));
  });

  it('keeps no copy in localStorage: a thread-wide copy could seed another concept', () => {
    expect(target().keepLocalCopy).toBe(false);
  });

  it("continues the thread's newest concept", async () => {
    get.mockResolvedValue({ items: [saved('d-1', 'half af'), saved('d-0', 'ouder')] });
    const { text } = mountStore();
    await flushPromises();

    expect(get).toHaveBeenCalledWith(LIST);
    expect(text.value).toBe('half af');
  });

  it('continues exactly the concept it was opened on, from Concepten', async () => {
    get.mockResolvedValue(saved('d-7', 'dit concept'));
    const { text } = mountStore('d-7');
    await flushPromises();

    expect(get).toHaveBeenCalledWith('/api/mm/reply-drafts/d-7');
    expect(text.value).toBe('dit concept');
  });

  it('creates a concept on the first save, with the labels Concepten shows, then updates it', async () => {
    vi.useFakeTimers();
    const { text } = mountStore();
    await flushPromises();

    await type(text, 'nieuw antwoord');
    expect(post).toHaveBeenCalledWith('/api/mm/reply-drafts', {
      account_id: 'acc-1',
      channel_id: 'chan-1',
      root_id: 'root-1',
      content: 'nieuw antwoord',
      file_refs: [],
      channel_type: 'O',
      channel_display_name: 'Algemeen',
      team_display_name: 'Dev',
    }, { keepalive: false });

    await type(text, 'nieuw antwoord, langer');
    expect(post).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledWith('/api/mm/reply-drafts/d-new', {
      content: 'nieuw antwoord, langer',
      file_refs: [],
    }, { keepalive: false });
  });

  it('writes to the concept it continues rather than starting another', async () => {
    vi.useFakeTimers();
    get.mockResolvedValue({ items: [saved('d-1', 'half af')] });
    const { text } = mountStore();
    await flushPromises();

    await type(text, 'half af, verder');

    expect(post).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledWith('/api/mm/reply-drafts/d-1', expect.anything(), { keepalive: false });
  });

  // Two saves one debounce apart, the first still creating: without the queue
  // both would create, and the thread would hold two copies of one reply.
  it('creates once while a second save waits for the first', async () => {
    vi.useFakeTimers();
    let finish: (v: unknown) => void = () => {};
    post.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const { text } = mountStore();
    await flushPromises();

    await type(text, 'een');
    await type(text, 'een twee');
    expect(post).toHaveBeenCalledTimes(1);
    expect(put).not.toHaveBeenCalled();

    finish(saved('d-new'));
    await flushPromises();
    expect(post).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledWith('/api/mm/reply-drafts/d-new', expect.objectContaining({ content: 'een twee' }), { keepalive: false });
  });

  it('starts a new concept when the one it was writing to was thrown away elsewhere', async () => {
    vi.useFakeTimers();
    get.mockResolvedValue({ items: [saved('d-1', 'half af')] });
    put.mockRejectedValueOnce(new ApiError(404, null, 'niet gevonden'));
    const { text } = mountStore();
    await flushPromises();

    await type(text, 'toch verder');

    expect(post).toHaveBeenCalledWith('/api/mm/reply-drafts', expect.objectContaining({ content: 'toch verder' }), { keepalive: false });
  });

  // Marking the message read closes the row, and the composer with it,
  // possibly inside the debounce window.
  it('still saves a keystroke when the composer closes before the debounce', async () => {
    vi.useFakeTimers();
    const { wrapper, text } = mountStore();
    await flushPromises();

    text.value = 'net getypt';
    await flushPromises();
    wrapper.unmount();
    await flushPromises();

    expect(post).toHaveBeenCalledWith('/api/mm/reply-drafts', expect.objectContaining({ content: 'net getypt' }), { keepalive: false });
  });

  // Answering another message closes this composer; coming back opens a new
  // one on the same query cache, which still held "no concept" from the first
  // open, and the next keystroke started a second concept.
  it('reopens on the concept it saved, not on what it found when first opened', async () => {
    vi.useFakeTimers();
    const queryClient = new QueryClient();
    const first = mountStore(undefined, queryClient);
    await flushPromises();
    await type(first.text, 'half af');
    first.wrapper.unmount();

    const again = mountStore(undefined, queryClient);
    await flushPromises();
    expect(again.text.value).toBe('half af');

    await type(again.text, 'half af, verder');
    expect(post).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledWith('/api/mm/reply-drafts/d-new', expect.objectContaining({ content: 'half af, verder' }), { keepalive: false });
  });

  it('forgets a thrown-away concept, so reopening starts clean', async () => {
    const queryClient = new QueryClient();
    get.mockResolvedValueOnce({ items: [saved('d-1', 'half af')] });
    const first = mountStore(undefined, queryClient);
    await flushPromises();
    first.store().discard();
    await flushPromises();
    first.wrapper.unmount();

    const again = mountStore(undefined, queryClient);
    await flushPromises();
    expect(again.text.value).toBe('');
  });

  // The text is taken from the first load only, so the id must be too: after a
  // send or discard the reload may turn up an older concept of the thread,
  // whose text this composer never showed.
  it('starts a new concept after a discard, never writing over an older one', async () => {
    vi.useFakeTimers();
    get.mockResolvedValueOnce({ items: [saved('d-1', 'half af')] });
    get.mockResolvedValue({ items: [saved('d-0', 'ouder concept')] });
    const { store, text } = mountStore();
    await flushPromises();

    store().discard();
    await flushPromises();
    await type(text, 'iets nieuws');

    expect(put).not.toHaveBeenCalledWith('/api/mm/reply-drafts/d-0', expect.anything());
    expect(post).toHaveBeenCalledWith('/api/mm/reply-drafts', expect.objectContaining({ content: 'iets nieuws' }), { keepalive: false });
  });

  it('deletes the concept it writes to on discard', async () => {
    get.mockResolvedValue({ items: [saved('d-1', 'half af')] });
    const { store } = mountStore();
    await flushPromises();

    store().discard();
    await flushPromises();

    expect(del).toHaveBeenCalledWith('/api/mm/reply-drafts/d-1');
  });

  it('deletes nothing when it never stored a concept', async () => {
    const { store } = mountStore();
    await flushPromises();

    store().discard();
    await flushPromises();

    expect(del).not.toHaveBeenCalled();
  });
});

describe('channelMessageTarget', () => {
  const get = vi.mocked(api.get);
  const put = vi.mocked(api.put);
  const del = vi.mocked(api.delete);
  const UNREAD_KEY = ['unread', 'acc-1'];

  function channel(accountId = 'acc-1') {
    return channelMessageTarget({
      accountId,
      channelId: 'chan-1',
      channelTarget: { kind: 'channel', name: 'Algemeen · Dev' },
    });
  }

  function mountSender(queryClient = new QueryClient()): ReplySender {
    let sender!: ReplySender;
    const Harness = defineComponent({
      setup() {
        sender = channel().useSender();
        return () => null;
      },
    });
    mount(Harness, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
    return sender;
  }

  const FILES_FLAG = 'waggle:draft:reply:files:channel:acc-1:chan-1';

  /** The store as a composer holding `fileRefs` gets it. */
  function mountStore(fileRefs = ref<string[]>([])): ReplyDraftStore {
    let store!: ReplyDraftStore;
    const Harness = defineComponent({
      setup() {
        store = channel().useDraftStore({
          text: ref(''),
          fileRefs,
          onTextLoaded: () => {},
          onFilesLoaded: () => {},
        });
        return () => null;
      },
    });
    mount(Harness, { global: { plugins: [VueQueryPlugin] } });
    return store;
  }

  beforeEach(() => {
    for (const m of [get, post, put, del]) m.mockReset();
    post.mockResolvedValue({ post_id: 'p-1', channel_id: 'chan-1' });
    window.localStorage.clear();
  });

  it('answers nothing: the schedule presets only, no thread or channel choice', () => {
    expect(channel().options).toBe(SCHEDULE_ONLY);
    expect(channel().channelTarget()).toBeNull();
    expect(channel().queueCardId).toBeNull();
  });

  it.each(['dm', 'group'] as const)('can hold a message in a %s back', (kind) => {
    const target = channelMessageTarget({
      accountId: 'acc-1',
      channelId: 'chan-1',
      channelTarget: { kind, name: 'Noor' },
    });
    expect(target.options).toBe(CONVERSATION_SCHEDULE);
  });

  it.each([
    [{ kind: 'channel', name: 'Algemeen · Dev' }, 'Bericht in kanaal Algemeen · Dev'],
    [{ kind: 'dm', name: 'Noor Bakker' }, 'Bericht aan Noor Bakker'],
    [{ kind: 'group', name: 'Noor, Alex' }, 'Bericht in groepsgesprek Noor, Alex'],
    [{ kind: 'channel', name: '' }, 'Bericht'],
  ] as const)('names where the message goes: %o', (channelTarget, label) => {
    const target = channelMessageTarget({ accountId: 'acc-1', channelId: 'chan-1', channelTarget });
    expect(target.accessibleLabel).toBe(label);
  });

  // Said in a notification once the page is left: it has to name the place.
  it.each([
    [
      { kind: 'channel', name: 'Algemeen · Dev' },
      'Verzenden in kanaal Algemeen · Dev is mislukt. Je tekst staat daar nog in het berichtveld.',
    ],
    [
      { kind: 'dm', name: 'Noor Bakker' },
      'Verzenden aan Noor Bakker is mislukt. Je tekst staat daar nog in het berichtveld.',
    ],
    [
      { kind: 'group', name: '' },
      'Verzenden is mislukt. Je tekst staat nog in het berichtveld.',
    ],
  ] as const)('says where a send failed and that the text is kept: %o', (channelTarget, notice) => {
    const target = channelMessageTarget({ accountId: 'acc-1', channelId: 'chan-1', channelTarget });
    expect(target.failedSendNotice).toBe(notice);
  });

  describe('attachments, which only the open composer holds', () => {
    it.each([
      [['ref-1'], 'De bijlage is niet bewaard. Voeg die opnieuw toe.'],
      [['ref-1', 'ref-2'], 'De bijlagen zijn niet bewaard. Voeg ze opnieuw toe.'],
    ])('says on return that %j did not survive leaving', async (refs, notice) => {
      const fileRefs = ref<string[]>([]);
      expect(mountStore(fileRefs).notice?.value).toBeNull();
      fileRefs.value = refs;
      await flushPromises();

      expect(mountStore().notice?.value).toBe(notice);
      // Said once: a second return has nothing left to report.
      expect(mountStore().notice?.value).toBeNull();
    });

    it('drops the notice once an attachment is added again', async () => {
      window.localStorage.setItem(FILES_FLAG, '1');
      const fileRefs = ref<string[]>([]);
      const store = mountStore(fileRefs);
      expect(store.notice?.value).not.toBeNull();

      fileRefs.value = ['ref-2'];
      await flushPromises();
      expect(store.notice?.value).toBeNull();
    });

    it('has nothing to report after the writer took the attachment off', async () => {
      const fileRefs = ref<string[]>([]);
      mountStore(fileRefs);
      fileRefs.value = ['ref-1', 'ref-2'];
      await flushPromises();
      fileRefs.value = [];
      await flushPromises();

      expect(window.localStorage.getItem(FILES_FLAG)).toBeNull();
      expect(mountStore().notice?.value).toBeNull();
    });

    it.each(['markConsumed', 'discard'] as const)(
      'has nothing to report after the message went out (%s)',
      async (done) => {
        const fileRefs = ref<string[]>([]);
        const store = mountStore(fileRefs);
        fileRefs.value = ['ref-1'];
        await flushPromises();
        expect(window.localStorage.getItem(FILES_FLAG)).toBe('1');

        store[done]();
        expect(mountStore().notice?.value).toBeNull();
      },
    );

    // Signing out sweeps this prefix. The flag must not outlive the texts.
    it('remembers it under the prefix the reply texts are kept under', async () => {
      const fileRefs = ref<string[]>([]);
      mountStore(fileRefs);
      fileRefs.value = ['ref-1'];
      await flushPromises();
      expect(Object.keys(window.localStorage)).toEqual([FILES_FLAG]);
      expect(FILES_FLAG.startsWith('waggle:draft:reply:')).toBe(true);
    });
  });

  // A Mattermost channel id is only unique within its own server.
  it('keeps what is typed in this browser, per channel on its own server', () => {
    expect(channel().keepLocalCopy).toBe(true);
    expect(channel().key).toBe('channel:acc-1:chan-1');
    expect(channel('acc-2').key).not.toBe(channel().key);
  });

  it('stores no concept, so there is none to save or to throw away', async () => {
    let store!: ReplyDraftStore;
    const text = ref('');
    const Harness = defineComponent({
      setup() {
        store = channel().useDraftStore({
          text,
          fileRefs: ref([]),
          onTextLoaded: () => {},
          onFilesLoaded: () => {},
        });
        return () => null;
      },
    });
    mount(Harness, { global: { plugins: [VueQueryPlugin] } });

    text.value = 'half af';
    await flushPromises();
    store.markConsumed();
    store.discard();
    await flushPromises();

    expect(store.savedAt.value).toBeNull();
    expect(store.error.value).toBeNull();
    for (const m of [get, post, put, del]) expect(m).not.toHaveBeenCalled();
  });

  it('sends down the new-message route and refreshes the channel and what is unread', async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const sender = mountSender(queryClient);

    await sender.send({
      message: 'hallo kanaal',
      fileRefs: ['ref-1'],
      idempotencyKey: 'idem-1',
      // The composer always passes one. A message of its own has no thread.
      destination: 'thread',
    });

    expect(post.mock.calls.map((c) => c[0])).toEqual(['/api/messages']);
    expect(bodyOf('/api/messages')).toMatchObject({
      account_id: 'acc-1',
      channel_id: 'chan-1',
      content: 'hallo kanaal',
      file_refs: ['ref-1'],
      pending_post_id: 'idem-1',
    });
    expect(bodyOf('/api/messages').dm_user_id).toBeUndefined();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: UNREAD_KEY });
  });

  it('refreshes nothing when the send fails, and hands the failure on', async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    post.mockRejectedValue(new ApiError(502, null, 'Mattermost is niet bereikbaar'));
    const sender = mountSender(queryClient);

    await expect(
      sender.send({ message: 'x', fileRefs: [], idempotencyKey: 'idem-1', destination: 'thread' }),
    ).rejects.toThrow('Mattermost is niet bereikbaar');
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: UNREAD_KEY });
  });

  it('schedules down the new-message route, with the choice to hold it back', async () => {
    const sender = mountSender();

    await sender.schedule(ARGS);

    expect(post.mock.calls.map((c) => c[0])).toEqual(['/api/scheduled-posts']);
    expect(bodyOf('/api/scheduled-posts')).toMatchObject({
      account_id: 'acc-1',
      channel_id: 'chan-1',
      content: 'straks',
      scheduled_at: ARGS.scheduledAt,
      idempotency_key: ARGS.idempotencyKey,
    });
    expect(bodyOf('/api/scheduled-posts').abort_on_thread_change).toBe(true);
  });

  // A 401 on these routes is a dead Mattermost token. Read as an ended Waggle
  // session it would sweep the local copy, the only one this target has.
  it.each([
    ['/api/messages', (sender: ReplySender) => sender.send({ ...ARGS })],
    ['/api/scheduled-posts', (sender: ReplySender) => sender.schedule(ARGS)],
  ] as const)('keeps a 401 on %s from signing the writer out', async (url, act) => {
    await act(mountSender());
    const call = post.mock.calls.find((c) => c[0] === url);
    expect(call?.[2]).toEqual({ skipAuthRedirect: true });
  });
});

describe('useChannelTypeahead', () => {
  const noor = { mm_user_id: 'u-noor', username: 'noor', display_name: 'Noor' };
  const algemeen = { channel_id: 'chan-1', name: 'algemeen', display_name: 'Algemeen' };

  function typeahead(account: string | null, channel: string | null) {
    const accountId = ref(account);
    const channelId = ref(channel);
    let result!: ReturnType<typeof useChannelTypeahead>;
    mount(
      defineComponent({
        setup() {
          result = useChannelTypeahead(accountId, channelId);
          return () => h('div');
        },
      }),
      { global: { plugins: [VueQueryPlugin] } },
    );
    return { accountId, channelId, ...result };
  }

  beforeEach(() => {
    post.mockReset().mockResolvedValue({ users: [noor], channels: [algemeen] });
  });

  it('follows the server and the channel a new message is given later on', async () => {
    const { accountId, channelId, mentions, channels } = typeahead('acc-1', 'chan-1');
    const before = mentions.value.fetch;
    accountId.value = 'acc-2';
    channelId.value = 'chan-2';

    expect(mentions.value.accountId).toBe('acc-2');
    // The editor may hold on to the one it was mounted with.
    expect(await before('no')).toEqual([noor]);
    expect(await channels.value.fetch('al')).toEqual([algemeen]);
    expect(post.mock.calls.map((c) => c[1])).toEqual([
      { account_id: 'acc-2', channel_id: 'chan-2', q: 'no', kind: 'user' },
      { account_id: 'acc-2', channel_id: 'chan-2', q: 'al', kind: 'channel' },
    ]);
  });

  it('finds nobody without a channel, but still finds channels', async () => {
    const { mentions, channels } = typeahead('acc-1', null);

    expect(await mentions.value.fetch('no')).toEqual([]);
    expect(post).not.toHaveBeenCalled();
    expect(await channels.value.fetch('al')).toEqual([algemeen]);
  });

  it('asks nothing without a server', async () => {
    const { mentions, channels } = typeahead(null, 'chan-1');

    expect(await mentions.value.fetch('no')).toEqual([]);
    expect(await channels.value.fetch('al')).toEqual([]);
    expect(post).not.toHaveBeenCalled();
  });
});
