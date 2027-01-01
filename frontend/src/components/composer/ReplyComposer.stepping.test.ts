// Stepping between cards inside the open modal (j/k, CardDetailsModal) keys
// ReplyComposer by card.id, so a step is a real unmount+remount of this
// component rather than a prop update on the same instance. This file proves
// the one thing that must survive that: a delayed send scheduled for card A
// still fires against card A even after the user has already stepped away
// to card B before the undo window elapses.
//
// Unlike ReplyComposer.test.ts (which auto-fires the delayed send
// immediately, so there is no "still pending" window to step during), the
// mock here holds fire() until the test calls it explicitly.
import { VueQueryPlugin, QueryClient } from '@tanstack/vue-query';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';

import ReplyComposer from './ReplyComposer.vue';
import { cardReplyTarget, channelMessageTarget } from './replyTarget';
import SendButton from './SendButton.vue';

// The editor -> a bare textarea. Mocked for the same reason the other composer
// suites do it: <waggle-text-editor> needs `attachInternals`, which happy-dom
// lacks, and importing it re-registers the `nldd-*` tags test-setup stubs.
vi.mock('./nldd/NlddMarkdownEditor.vue', () => ({
  default: defineComponent({
    name: 'NlddMarkdownEditor',
    props: [
      'value', 'onChange', 'onReady', 'onKeyDown', 'placeholder', 'readOnly',
      'accessibleLabel', 'mentions', 'notesMarks', 'rows',
    ],
    setup(props) {
      return () =>
        h('textarea', {
          'data-testid': 'mock-editor',
          value: props.value,
          onInput: (e: Event) => props.onChange?.((e.target as HTMLTextAreaElement).value),
        });
    },
  }),
}));

interface PendingSend {
  fire: () => Promise<unknown>;
  onCancel?: () => void;
  onError?: (err: unknown) => void;
}

const pendingSends = new Map<string, PendingSend>();

vi.mock('../../lib/delayedSend', () => ({
  scheduleDelayedSend: (args: { key: string } & PendingSend) => {
    pendingSends.set(args.key, args);
  },
  cancelDelayedSend: (key: string) => pendingSends.delete(key),
  _resetDelayedSendForTests: () => pendingSends.clear(),
  SEND_UNDO_WINDOW_MS: 10_000,
  // Test-only: run a specific pending send now, as the real runner's
  // setTimeout would once the undo window elapses.
  __firePending: async (key: string) => {
    const entry = pendingSends.get(key);
    if (!entry) throw new Error(`no pending send scheduled for key "${key}"`);
    pendingSends.delete(key);
    await entry.fire().catch(entry.onError ?? (() => {}));
  },
}));

const fakeChain = { focus: () => fakeChain, insertContent: () => fakeChain, run: () => {} };
const fakeEditor = { chain: () => fakeChain, on: () => {}, off: () => {}, isActive: () => false };

vi.mock('./MarkdownEditor.vue', () => ({
  default: defineComponent({
    name: 'MarkdownEditor',
    props: ['value', 'onChange', 'onReady', 'onKeyDown', 'placeholder', 'readOnly', 'extraExtensions'],
    setup(props) {
      return () =>
        h('textarea', {
          'data-testid': 'mock-editor',
          value: props.value,
          onInput: (e: Event) => {
            props.onChange?.((e.target as HTMLTextAreaElement).value);
          },
        });
    },
    mounted() {
      (this.$props as { onReady?: (e: unknown) => void }).onReady?.(fakeEditor);
    },
  }),
}));

vi.mock('./FormatToolbar.vue', () => ({
  default: defineComponent({ name: 'FormatToolbar', setup: () => () => null }),
}));

vi.mock('../scheduling/ScheduledStrip.vue', () => ({
  default: defineComponent({
    name: 'ScheduledStrip',
    props: ['cardId'],
    setup: () => () => null,
  }),
}));

vi.mock('./SavedIndicator.vue', () => ({
  default: defineComponent({ name: 'SavedIndicator', props: ['error'], setup: () => () => null }),
}));

const replyMutateAsync = vi.fn();
vi.mock('../../api/hooks', () => ({
  useCreateReply: () => ({ mutateAsync: replyMutateAsync }),
  usePatchCard: () => ({ mutate: vi.fn() }),
  useCancelCleanup: () => ({ mutateAsync: vi.fn() }),
}));

const deleteDraftMutate = vi.fn();
const sendMessageMutateAsync = vi.fn();
vi.mock('../../api/outgoingPosts', () => ({
  useSendMessage: () => ({ mutateAsync: sendMessageMutateAsync }),
  useCreateNewMessageScheduled: () => ({ mutateAsync: vi.fn(), isPending: { value: false } }),
  useCreateScheduled: () => ({ mutate: vi.fn(), isPending: { value: false } }),
  useDeleteDraft: () => ({ mutate: deleteDraftMutate, mutateAsync: vi.fn().mockResolvedValue(undefined) }),
  useDraft: () => ({ isLoading: { value: false }, data: { value: null } }),
  useSaveDraft: () => ({ mutate: vi.fn(), isPending: { value: false } }),
  uploadOutgoingFile: async (f: File) => ({ ref: 'r-1', name: f.name, size: 1, mime: 'text/plain' }),
}));

import { __firePending } from '../../lib/delayedSend';
import { _resetPendingDraftsForTests } from '../../lib/pendingDrafts';
import { _resetDelayedDiscardForTests } from '../../lib/delayedDiscard';
import { _resetNotificationsForTests, useNotificationList } from '../notifications';

// Host mirrors CardDetailsModal: ReplyComposer keyed by cardId, so switching
// cardId is a real unmount+remount, not a prop update.
const Host = defineComponent({
  setup() {
    const cardId = ref('card-A');
    return { cardId };
  },
  render() {
    return h(ReplyComposer, {
      key: this.cardId,
      target: cardReplyTarget({
        cardId: this.cardId,
        card: () => null,
        cardContent: () => null,
      }),
    });
  },
});

function createWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { plugins: [[VueQueryPlugin, { queryClient: qc }]] as const };
}

async function typeIntoEditor(wrapper: ReturnType<typeof mount>, value: string) {
  const el = wrapper.find('[data-testid="mock-editor"]').element as HTMLTextAreaElement;
  el.value = value;
  await wrapper.find('[data-testid="mock-editor"]').trigger('input');
}

describe('ReplyComposer stepping (keyed remount on card change)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    replyMutateAsync.mockReset().mockResolvedValue({ post_id: 'p-x', created_at: 1 });
    deleteDraftMutate.mockClear();
    pendingSends.clear();
    _resetPendingDraftsForTests();
    _resetDelayedDiscardForTests();
  });

  afterEach(() => {
    _resetDelayedDiscardForTests();
  });

  it('a send pending for card A still fires against card A after stepping to card B', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(Host, { global: { plugins } });

    await typeIntoEditor(wrapper, 'antwoord voor A');
    const sendBtn = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
    await sendBtn?.trigger('click');
    // scheduleDelayedSend has captured the fire() closure; it has NOT run yet.
    expect(replyMutateAsync).not.toHaveBeenCalled();

    // Step to card B: the host's key change unmounts A's ReplyComposer
    // instance and mounts a fresh one. The pending send belongs to the
    // detached instance, not the router of `cardId`.
    wrapper.vm.cardId = 'card-B';
    await flushPromises();

    // The undo window elapses while the user is already looking at B.
    await __firePending('card:card-A');
    await flushPromises();

    expect(replyMutateAsync).toHaveBeenCalledTimes(1);
    expect(replyMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ cardId: 'card-A', message: 'antwoord voor A' }),
    );
  });

  it('stepping to card B does not carry over card A draft text', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(Host, { global: { plugins } });

    await typeIntoEditor(wrapper, 'antwoord voor A');
    expect((wrapper.find('[data-testid="mock-editor"]').element as HTMLTextAreaElement).value).toBe(
      'antwoord voor A',
    );

    wrapper.vm.cardId = 'card-B';
    await flushPromises();

    expect((wrapper.find('[data-testid="mock-editor"]').element as HTMLTextAreaElement).value).toBe('');
  });

  it('stepping back to card A restores its own draft', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(Host, { global: { plugins } });

    await typeIntoEditor(wrapper, 'antwoord voor A');
    // localStorage write is debounced (500ms); flush it via the real timer
    // is unnecessary here since useReplyDraft's setText also sets text.value
    // synchronously - the debounce only affects persistence. Wait for the
    // debounce so the value is actually in storage before we unmount A.
    await new Promise((resolve) => setTimeout(resolve, 600));

    wrapper.vm.cardId = 'card-B';
    await flushPromises();
    wrapper.vm.cardId = 'card-A';
    await flushPromises();

    expect((wrapper.find('[data-testid="mock-editor"]').element as HTMLTextAreaElement).value).toBe(
      'antwoord voor A',
    );
  });

  it('stepping to card B does not carry over card A destination choice', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(Host, { global: { plugins } });

    await wrapper.findComponent(SendButton).vm.$emit('update:destination', 'channel');
    expect(wrapper.findComponent(SendButton).props('destination')).toBe('channel');

    wrapper.vm.cardId = 'card-B';
    await flushPromises();

    // A fresh instance, so the ref is back at its default - not carried over
    // from the detached card-A instance.
    expect(wrapper.findComponent(SendButton).props('destination')).toBe('thread');
  });
});

// The channel page's own message field: the local copy is the only one, and
// leaving the page takes the composer - and its error line - away.
describe('ReplyComposer on a channel page that is left', () => {
  const KEY = 'channel:acc-1:chan-1';
  const NOTICE = 'Verzenden in kanaal Algemeen is mislukt. Je tekst staat daar nog in het berichtveld.';

  const ChannelHost = defineComponent({
    setup() {
      const open = ref(true);
      return { open };
    },
    render() {
      if (!this.open) return h('div');
      return h(ReplyComposer, {
        target: channelMessageTarget({
          accountId: 'acc-1',
          channelId: 'chan-1',
          channelTarget: { kind: 'channel', name: 'Algemeen' },
        }),
      });
    },
  });

  async function sendFrom(wrapper: ReturnType<typeof mount>): Promise<void> {
    await typeIntoEditor(wrapper, 'tot morgen');
    const sendBtn = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
    await sendBtn?.trigger('click');
  }

  beforeEach(() => {
    window.localStorage.clear();
    sendMessageMutateAsync.mockReset().mockRejectedValue(new Error('Mattermost is niet bereikbaar'));
    pendingSends.clear();
    _resetPendingDraftsForTests();
    _resetNotificationsForTests();
  });

  it('says in a notification that the send failed, and keeps the text', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ChannelHost, { global: { plugins } });
    await sendFrom(wrapper);

    // Away inside the undo window, and inside the local copy's debounce.
    wrapper.vm.open = false;
    await flushPromises();
    await __firePending(KEY);
    await flushPromises();

    expect(useNotificationList().value).toMatchObject([{ message: NOTICE, variant: 'critical' }]);
    expect(window.localStorage.getItem(`waggle:draft:reply:${KEY}`)).toBe('tot morgen');
  });

  it('reports it on its own error line while the page is still open', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ChannelHost, { global: { plugins } });
    await sendFrom(wrapper);

    await __firePending(KEY);
    await flushPromises();

    expect(useNotificationList().value).toEqual([]);
    expect(wrapper.find('[role="alert"]').text()).toBe('Mattermost is niet bereikbaar');
  });

  it('raises nothing when a send made before leaving goes through', async () => {
    sendMessageMutateAsync.mockResolvedValue({ post_id: 'p-1', channel_id: 'chan-1' });
    const { plugins } = createWrapper();
    const wrapper = mount(ChannelHost, { global: { plugins } });
    await sendFrom(wrapper);

    wrapper.vm.open = false;
    await flushPromises();
    await __firePending(KEY);
    await flushPromises();

    expect(useNotificationList().value).toEqual([]);
    expect(window.localStorage.getItem(`waggle:draft:reply:${KEY}`)).toBeNull();
  });

  it('says on its error line that an attachment did not survive leaving', () => {
    window.localStorage.setItem(`waggle:draft:reply:files:${KEY}`, '1');
    const { plugins } = createWrapper();
    const wrapper = mount(ChannelHost, { global: { plugins } });

    expect(wrapper.find('[role="alert"]').text()).toBe(
      'De bijlage is niet bewaard. Voeg die opnieuw toe.',
    );
  });
});
