// What the Postvak target actually sends when the schedule panel's
// "Annuleer als de thread verandert" is ticked. The panel only draws that box
// when the target says it can honour it, so both halves are asserted here:
// the option is on, and the flag survives the trip to the request body.
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount, flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';

import { postReplyTarget, type ReplyDraftStore, type ReplyScheduleArgs } from './replyTarget';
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

function target(draftId?: string) {
  return postReplyTarget({
    accountId: 'acc-1',
    channelId: 'chan-1',
    postId: 'post-1',
    authorName: 'Noor',
    channelTarget: { kind: 'channel', name: 'algemeen' },
    draftId,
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
    // Nothing thread-shaped travels along: the post answers no message.
    expect(bodyOf('/api/scheduled-posts')).not.toHaveProperty('abort_on_thread_change');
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
