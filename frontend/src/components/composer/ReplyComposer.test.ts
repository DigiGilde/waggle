// frontend/src/components/composer/ReplyComposer.test.ts
import { VueQueryPlugin, QueryClient } from '@tanstack/vue-query';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

import ReplyComposer from './ReplyComposer.vue';
import { cardReplyTarget } from './replyTarget';
import SendButton from './SendButton.vue';
import { setShortcutsEnabled } from '../../lib/shortcuts';

interface DelayedSendArgs {
  key: string;
  message: string;
  fire: () => Promise<unknown>;
  onCancel?: () => void;
  onError?: (err: unknown) => void;
}

// What the undo window does with the queued send. The default fires it right
// away so tests need no fake timers; the undo tests swap in onCancel instead.
const fireImmediately = (args: DelayedSendArgs) => {
  args.fire().catch(args.onError ?? (() => {}));
};
let delayedSendImpl: (args: DelayedSendArgs) => void = fireImmediately;

// Mock delayedSend to avoid transitive import of Toast.tsx (still React).
vi.mock('../../lib/delayedSend', () => ({
  scheduleDelayedSend: (args: DelayedSendArgs) => delayedSendImpl(args),
  cancelDelayedSend: () => false,
  _resetDelayedSendForTests: () => {},
  SEND_UNDO_WINDOW_MS: 10_000,
}));

// The completion path leans on the real cleanup notification in CardActions; here it
// is captured so "no cleanup was scheduled" is assertable.
const scheduleCleanupNotification = vi.fn();
vi.mock('../../lib/cleanupNotification', () => ({
  scheduleCleanupNotification: (args: unknown) => scheduleCleanupNotification(args),
}));

// The mention source MessageEditor hands the editor, captured so the wiring can
// be asserted without booting the custom element.
let capturedMentions: { fetch?: unknown; accountId?: unknown } | null = null;

// A stand-in for the editor element, reported through onReady the way the real
// wrapper does, so MessageEditor's focus() has something to call through to for
// the 'exposes focus()' test below.
const fakeEditor = { focus: () => {}, insertAtCursor: () => {} };

// The editor -> a plain <textarea> driving onChange. Mocked at this level
// because <waggle-text-editor> needs `attachInternals`, which happy-dom lacks,
// and its import would re-register the NLDD tags the setup file stubs.
vi.mock('./nldd/NlddMarkdownEditor.vue', () => ({
  default: defineComponent({
    name: 'NlddMarkdownEditor',
    props: [
      'value', 'onChange', 'onReady', 'onKeyDown', 'placeholder', 'readOnly',
      'accessibleLabel', 'mentions', 'notesMarks', 'rows',
    ],
    setup(props) {
      capturedMentions = (props.mentions as typeof capturedMentions) ?? null;
      return () =>
        h('textarea', {
          'data-testid': 'mock-editor',
          value: props.value,
          placeholder: props.placeholder,
          readOnly: props.readOnly,
          onInput: (e: Event) => {
            props.onChange?.((e.target as HTMLTextAreaElement).value);
          },
          onKeydown: (e: KeyboardEvent) => {
            props.onKeyDown?.(e);
          },
        });
    },
    mounted() {
      (this.$props as { onReady?: (e: unknown) => void }).onReady?.(fakeEditor);
    },
  }),
}));

// Real FormatToolbar expects a real Tiptap Editor (activeFormatKeys(),
// getAttributes(), ...); the fake editor above only carries what
// MessageEditor.focus() needs. Stub it out - no test here interacts with it.
vi.mock('./FormatToolbar.vue', () => ({
  default: defineComponent({ name: 'FormatToolbar', setup: () => () => null }),
}));

// Mock ScheduledStrip - not relevant for these tests
vi.mock('../scheduling/ScheduledStrip.vue', () => ({
  default: defineComponent({
    name: 'ScheduledStrip',
    props: ['cardId'],
    setup() {
      return () => null;
    },
  }),
}));

// Mock SavedIndicator
vi.mock('./SavedIndicator.vue', () => ({
  default: defineComponent({
    name: 'SavedIndicator',
    props: ['error'],
    setup() {
      return () => null;
    },
  }),
}));

// Mock API hooks to avoid real network calls
const replyMutateAsync = vi.fn();
const patchCardMutate = vi.fn();
const cancelCleanupMutateAsync = vi.fn();
vi.mock('../../api/hooks', () => ({
  useCreateReply: () => ({
    mutateAsync: replyMutateAsync,
  }),
  usePatchCard: () => ({ mutate: patchCardMutate }),
  useCancelCleanup: () => ({ mutateAsync: cancelCleanupMutateAsync }),
}));

const deleteDraftMutate = vi.fn();
const deleteDraftMutateAsync = vi.fn();
const saveDraftMutate = vi.fn();
// What GET /api/cards/:id/draft hands back on mount. Null for every test but
// the seed guard.
let seededServerDraft: { content: string; files: unknown[]; updated_at: string } | null = null;
// Per-test upload behaviour: default resolves; the error test overrides it.
let uploadImpl: (f: File) => Promise<unknown> = async () => ({
  ref: 'r-1',
  name: 'a',
  size: 1,
  mime: 'text/plain',
});

const createScheduledMutateAsync = vi.fn();
const cancelScheduledMutate = vi.fn();
vi.mock('../../api/outgoingPosts', () => ({
  useCreateScheduled: () => ({ mutateAsync: createScheduledMutateAsync, isPending: { value: false } }),
  useCancelScheduled: () => ({ mutate: cancelScheduledMutate }),
  useDeleteDraft: () => ({ mutate: deleteDraftMutate, mutateAsync: deleteDraftMutateAsync }),
  useDraft: () => ({
    isLoading: { value: false },
    data: { value: seededServerDraft },
  }),
  useSaveDraft: () => ({
    mutate: saveDraftMutate,
    isPending: { value: false },
  }),
  uploadOutgoingFile: (f: File) => uploadImpl(f),
}));

import { _resetPendingDraftsForTests } from '../../lib/pendingDrafts';
import {
  DISCARD_UNDO_WINDOW_MS,
  discardKeyFor,
  scheduleDelayedDiscard,
  _resetDelayedDiscardForTests,
} from '../../lib/delayedDiscard';
import { _resetNotificationsForTests, useNotificationList } from '../../components/notifications/useNotifications';

// Every mount answers a card, built the way CardDetailsModal builds it.
function cardTarget(
  cardId: string,
  extra: {
    card?: import('../../types/api').Card | null;
    cardContent?: import('../../types/api').CardContent | null;
    track?: 'todo' | 'reading_list';
    accountId?: string | null;
  } = {},
) {
  return cardReplyTarget({
    cardId,
    card: () => extra.card ?? null,
    cardContent: () => extra.cardContent ?? null,
    track: extra.track ?? (extra.card?.track as 'todo' | 'reading_list' | undefined),
    accountId: extra.accountId ?? null,
  });
}

function createWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    qc,
    plugins: [[VueQueryPlugin, { queryClient: qc }]] as const,
  };
}

describe('ReplyComposer', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.stubGlobal('fetch', vi.fn());
    deleteDraftMutate.mockClear();
    // Report success, so useServerDraftSync sets savedAt - the signal that a row
    // exists server-side, which the empty-cleanup keys on.
    saveDraftMutate.mockReset().mockImplementation((_args, opts) => {
      (opts as { onSuccess?: (d: { updated_at: string }) => void })?.onSuccess?.({
        updated_at: '2026-08-05T12:00:00Z',
      });
    });
    replyMutateAsync.mockReset().mockResolvedValue({ post_id: 'p-x', created_at: 1 });
    deleteDraftMutateAsync.mockReset().mockResolvedValue(undefined);
    createScheduledMutateAsync.mockReset().mockResolvedValue({});
    cancelScheduledMutate.mockReset();
    patchCardMutate.mockReset();
    cancelCleanupMutateAsync.mockReset();
    scheduleCleanupNotification.mockReset();
    delayedSendImpl = fireImmediately;
    _resetPendingDraftsForTests();
    _resetDelayedDiscardForTests();
    _resetNotificationsForTests();
    seededServerDraft = null;
    uploadImpl = async () => ({ ref: 'r-1', name: 'a', size: 1, mime: 'text/plain' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    _resetDelayedDiscardForTests();
    _resetNotificationsForTests();
    setShortcutsEnabled(true);
  });

  // The fetcher and the account travel together: the avatar proxy 422s without
  // the account, which would silently degrade every row to initials.
  it('gives the editor a mention source carrying both the fetcher and the account', () => {
    capturedMentions = null;
    const { plugins } = createWrapper();
    mount(ReplyComposer, {
      props: { target: cardTarget('c-1', { accountId: 'acc-1' }) },
      global: { plugins },
    });
    expect(typeof capturedMentions?.fetch).toBe('function');
    expect(capturedMentions?.accountId).toBe('acc-1');
  });

  it('exposes focus(), delegating to the real MessageEditor\'s own focus()', () => {
    // MessageEditor itself is not mocked here (only its editor child is), so
    // calling through actually reaches the element, proving the one-line
    // delegation (editorRef.value?.focus()) is wired up. Whether focus then
    // lands on the editable rather than the host is the element's business.
    const chainFocusSpy = vi.spyOn(fakeEditor, 'focus');
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-1') },
      global: { plugins },
    });
    (wrapper.vm as unknown as { focus: () => void }).focus();
    expect(chainFocusSpy).toHaveBeenCalledOnce();
  });

  it('renders with a disabled Send button when empty', () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-1') },
      global: { plugins },
    });
    // Primary send button text is "Verzend"
    const sendBtn = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
    expect(sendBtn?.attributes('disabled')).toBeDefined();
  });

  async function typeIntoEditor(wrapper: ReturnType<typeof mount>, value: string) {
    const el = wrapper.find('[data-testid="mock-editor"]').element as HTMLTextAreaElement;
    el.value = value;
    await wrapper.find('[data-testid="mock-editor"]').trigger('input');
  }

  it('enables Send once user types content', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-1') },
      global: { plugins },
    });
    await typeIntoEditor(wrapper, 'hallo');
    const sendBtn = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
    expect(sendBtn?.attributes('disabled')).toBeUndefined();
  });

  it('Ctrl/Cmd+Shift+Enter opens the schedule popover from inside the editor', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-1') },
      global: { plugins },
    });
    await typeIntoEditor(wrapper, 'hallo');

    await wrapper.find('[data-testid="mock-editor"]').trigger('keydown', {
      key: 'Enter',
      ctrlKey: true,
      shiftKey: true,
    });

    const chevron = wrapper.findAll('button').find((b) => /bestemming en planning/i.test(
      b.attributes('aria-label') ?? '',
    ));
    expect(chevron?.attributes('aria-expanded')).toBe('true');
  });

  it('the schedule combination still works while the letter-shortcut setting is off', async () => {
    setShortcutsEnabled(false);
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-1') },
      global: { plugins },
    });
    await typeIntoEditor(wrapper, 'hallo');

    await wrapper.find('[data-testid="mock-editor"]').trigger('keydown', {
      key: 'Enter',
      ctrlKey: true,
      shiftKey: true,
    });

    const chevron = wrapper.findAll('button').find((b) => /bestemming en planning/i.test(
      b.attributes('aria-label') ?? '',
    ));
    expect(chevron?.attributes('aria-expanded')).toBe('true');
  });

  it('Ctrl/Cmd+Enter still sends, even with the schedule combination also wired', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-1') },
      global: { plugins },
    });
    await typeIntoEditor(wrapper, 'hallo');

    await wrapper.find('[data-testid="mock-editor"]').trigger('keydown', {
      key: 'Enter',
      ctrlKey: true,
    });
    await flushPromises();

    expect(replyMutateAsync).toHaveBeenCalledOnce();
  });

  it('shows read-preview after successful send', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-1') },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'hallo wereld');

    const sendBtn = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
    await sendBtn?.trigger('click');
    await flushPromises();

    expect(wrapper.find('[data-testid="reply-preview"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('hallo wereld');
  });

  it('drops the server draft after an immediate reply', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-1') },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'hallo');
    const sendBtn = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
    await sendBtn?.trigger('click');
    await flushPromises();

    expect(deleteDraftMutate).toHaveBeenCalledWith('c-1');
  });

  it('a failed attachment blocks scheduling with an actionable reason, announced live', async () => {
    uploadImpl = async () => {
      throw { detail: 'Dit bestand is te groot.' };
    };
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-1') },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'hallo');
    await wrapper.find('[data-state]').trigger('drop', {
      dataTransfer: { files: [new File(['x'], 'big.zip', { type: 'application/zip' })] },
    });
    await flushPromises();

    // Live region announces the failure (WCAG 4.1.3), not just a color change.
    const status = wrapper.find('[role="status"]');
    expect(status.exists()).toBe(true);
    expect(status.text().toLowerCase()).toContain('mislukt');

    // The schedule chevron is disabled (aria-disabled so it stays focusable and
    // its reason is read) and that reason is the actionable one, not the
    // misleading "wait until uploads finish".
    const chevron = wrapper.findAll('button').find((b) => /bestemming en planning/i.test(
      b.attributes('aria-label') ?? '',
    ));
    expect(chevron?.attributes('aria-disabled')).toBe('true');
    // The reason goes to nldd-tooltip, which shows it on focus as well as hover and
    // owns the aria-describedby wiring. Assert it wraps the chevron and not some
    // other control, since that is the part this component is responsible for.
    const tooltip = wrapper.findAll('nldd-tooltip').find(
      (t) => /mislukt/i.test(t.attributes('text') ?? ''),
    );
    expect(tooltip).toBeDefined();
    expect(tooltip!.find('button').attributes('aria-label')).toBe('Bestemming en planning');
  });

  it('clicking nieuw antwoord resets the composer', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-1') },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'hi');

    const sendBtn = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
    await sendBtn?.trigger('click');
    await flushPromises();

    const newReplyBtn = wrapper.findAll('button').find((b) => /nieuw antwoord/i.test(b.text()));
    await newReplyBtn?.trigger('click');
    await flushPromises();

    // After reset, editor is empty so Send button is disabled again
    const sendBtnAfter = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
    expect(sendBtnAfter?.attributes('disabled')).toBeDefined();
  });

  it('send cannot resurrect the deleted server draft via the debounced sync', async () => {
    // Regression: draft.clear() used to re-arm useServerDraftSync's 500ms debounce,
    // which PUT an empty draft AFTER the DELETE - re-creating the row server-side.
    // Own cardId: composers from earlier tests stay mounted and their (harmless)
    // debounce timers for c-1 fire during the wait below.
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-resurrect') },
      global: { plugins },
    });

    // Type and send immediately, inside the debounce window: the pending save is
    // consumed by the send, not flushed after the delete.
    await typeIntoEditor(wrapper, 'hallo');
    const sendBtn = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
    await sendBtn?.trigger('click');
    await flushPromises();
    expect(deleteDraftMutate).toHaveBeenCalledWith('c-resurrect');

    // Real debounce: give a leftover timer ample time to (wrongly) fire.
    await new Promise((r) => setTimeout(r, 700));
    await flushPromises();
    const savesForCard = saveDraftMutate.mock.calls.filter(
      (c) => (c[0] as { cardId: string }).cardId === 'c-resurrect',
    );
    expect(savesForCard).toEqual([]);
  });

  it('sends a stable idempotency key: reused on retry, rotated after an edit', async () => {
    replyMutateAsync
      .mockRejectedValueOnce(new Error('boom'))
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue({ post_id: 'p-x', created_at: 1 });
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-1') },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'hallo');
    const clickSend = async () => {
      const btn = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
      await btn?.trigger('click');
      await flushPromises();
    };

    await clickSend(); // fails
    await clickSend(); // retry of the same content: same key
    const key1 = replyMutateAsync.mock.calls[0][0].idempotencyKey;
    const key2 = replyMutateAsync.mock.calls[1][0].idempotencyKey;
    expect(key1).toEqual(expect.any(String));
    expect(key2).toBe(key1);

    // An edit makes it a new logical message: the key rotates.
    await typeIntoEditor(wrapper, 'hallo aangepast');
    await clickSend(); // succeeds
    const key3 = replyMutateAsync.mock.calls[2][0].idempotencyKey;
    expect(key3).toEqual(expect.any(String));
    expect(key3).not.toBe(key1);
  });

  // This composer has no discard button (that lives on the Concepten page), but
  // a concept discarded there can be open here, or be opened here, inside its
  // undo window. These two guard that overlap.
  it('carries no discard button of its own', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-no-discard') },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'iets');

    expect(wrapper.find('nldd-icon-button[icon="trash"]').exists()).toBe(false);
  });

  it('writing content takes back a discard started from the Concepten list', async () => {
    vi.useFakeTimers();
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-discard-typing') },
      global: { plugins },
    });

    scheduleDelayedDiscard({
      key: discardKeyFor({ id: 'd-1', card_id: 'c-discard-typing' }),
      fire: () => deleteDraftMutateAsync('c-discard-typing'),
    });
    await typeIntoEditor(wrapper, 'toch niet');

    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS * 2);

    // Without the cancel the timer would delete the row the text just went into.
    expect(deleteDraftMutateAsync).not.toHaveBeenCalled();
    expect(deleteDraftMutate).not.toHaveBeenCalled();
    const editor = wrapper.find('[data-testid="mock-editor"]').element as HTMLTextAreaElement;
    expect(editor.value).toBe('toch niet');
  });

  it('emptying the reply cleans the concept up after the window, without a notification', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-empty') },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'toch maar niet');
    // Real debounce, so the draft is actually saved and savedAt is set.
    await new Promise((r) => setTimeout(r, 700));
    await flushPromises();

    vi.useFakeTimers();
    await typeIntoEditor(wrapper, '');

    // Silent: the user is mid-edit and did not ask for a message.
    expect(useNotificationList().value).toEqual([]);
    expect(deleteDraftMutateAsync).not.toHaveBeenCalled();
    expect(deleteDraftMutate).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS);
    expect(deleteDraftMutate).toHaveBeenCalledWith('c-empty');
  });

  it('typing again inside that window keeps the concept', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-empty-undo') },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'even wissen om te herformuleren');
    await new Promise((r) => setTimeout(r, 700));
    await flushPromises();

    vi.useFakeTimers();
    await typeIntoEditor(wrapper, '');
    await typeIntoEditor(wrapper, 'zo dus');
    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS * 2);

    expect(deleteDraftMutateAsync).not.toHaveBeenCalled();

    expect(deleteDraftMutate).not.toHaveBeenCalled();
  });

  it('does not schedule a cleanup for the row a send already deleted', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-empty-after-send') },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'gaat weg');
    await new Promise((r) => setTimeout(r, 700));
    await flushPromises();

    vi.useFakeTimers();
    const sendBtn = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
    await sendBtn?.trigger('click');
    await flushPromises();

    // The send clears the editor and deletes the row itself; the empty editor
    // must not read as "the user emptied this" and queue a second delete.
    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS);
    // Once, by the send itself - not a second time by the empty-editor watcher.
    expect(deleteDraftMutate).toHaveBeenCalledTimes(1);
  });

  it('does not seed a concept that is inside its discard-undo window', async () => {
    seededServerDraft = { content: 'op weg naar buiten', files: [], updated_at: '2026-08-05T10:00:00Z' };
    scheduleDelayedDiscard({
      key: discardKeyFor({ id: 'd-2', card_id: 'c-discard-seed' }),
      fire: () => deleteDraftMutateAsync('c-discard-seed'),
    });

    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { target: cardTarget('c-discard-seed') },
      global: { plugins },
    });
    await flushPromises();

    // Reopening the card would otherwise show the concept the timer is about to
    // delete, and take its attachments down with it.
    const editor = wrapper.find('[data-testid="mock-editor"]').element as HTMLTextAreaElement;
    expect(editor.value).toBe('');
  });

  // The panel's radios only flip the native DOM element until a parent adopts
  // `update:destination`, so these assert the value the composer actually
  // SENDS rather than the prop on SendButton.
  describe('destination', () => {
    it('sends to the thread by default', async () => {
      const { plugins } = createWrapper();
      const wrapper = mount(ReplyComposer, {
        props: { target: cardTarget('c-1') },
        global: { plugins },
      });
      await typeIntoEditor(wrapper, 'hallo');
      const sendBtn = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
      await sendBtn?.trigger('click');
      await flushPromises();
      expect(replyMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ destination: 'thread' }),
      );
    });

    it('sends to the channel once picked', async () => {
      const { plugins } = createWrapper();
      const wrapper = mount(ReplyComposer, {
        props: { target: cardTarget('c-1') },
        global: { plugins },
      });
      await typeIntoEditor(wrapper, 'hallo');
      await wrapper.findComponent(SendButton).vm.$emit('update:destination', 'channel');
      // Label switches to "Verzend in kanaal" once channel is picked, so target
      // the primary button by position rather than its (now stale) text.
      await wrapper.findComponent(SendButton).find('button').trigger('click');
      await flushPromises();
      expect(replyMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ destination: 'channel' }),
      );
    });

    it('carries the destination into a scheduled post', async () => {
      const { plugins } = createWrapper();
      const wrapper = mount(ReplyComposer, {
        props: { target: cardTarget('c-1') },
        global: { plugins },
      });
      await typeIntoEditor(wrapper, 'hallo');
      await wrapper.findComponent(SendButton).vm.$emit('update:destination', 'channel');
      wrapper.findComponent(SendButton).props('onSchedule')({
        iso: '2026-08-14T09:00:00Z',
        abortOnThreadChange: false,
        markCardDoneOnSend: false,
      });
      expect(createScheduledMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ destination: 'channel' }),
      );
    });

    it('resets the destination after a send', async () => {
      const { plugins } = createWrapper();
      const wrapper = mount(ReplyComposer, {
        props: { target: cardTarget('c-1') },
        global: { plugins },
      });
      await typeIntoEditor(wrapper, 'hallo');
      await wrapper.findComponent(SendButton).vm.$emit('update:destination', 'channel');
      await wrapper.findComponent(SendButton).find('button').trigger('click');
      await flushPromises();

      // A send swaps to the "sent" confirmation view, which has no SendButton;
      // go back to the composer to read the reset value off its prop.
      const newReplyBtn = wrapper.findAll('button').find((b) => /nieuw antwoord/i.test(b.text()));
      await newReplyBtn?.trigger('click');
      expect(wrapper.findComponent(SendButton).props('destination')).toBe('thread');
    });

    it('resets the destination after a successful schedule', async () => {
      const { plugins } = createWrapper();
      const wrapper = mount(ReplyComposer, {
        props: { target: cardTarget('c-1') },
        global: { plugins },
      });
      await typeIntoEditor(wrapper, 'hallo');
      await wrapper.findComponent(SendButton).vm.$emit('update:destination', 'channel');
      wrapper.findComponent(SendButton).props('onSchedule')({
        iso: '2026-08-14T09:00:00Z',
        abortOnThreadChange: false,
        markCardDoneOnSend: false,
      });
      await flushPromises();
      expect(wrapper.findComponent(SendButton).props('destination')).toBe('thread');
    });

    it('labels the channel option from the content, and disables it without one', async () => {
      const { plugins } = createWrapper();
      const withCard = mount(ReplyComposer, {
        props: { target: cardTarget('c-1', {
          card: {
            id: 'c-1',
            source: 'mattermost',
            source_data: { channel_id: 'ch1', channel_type: 'O', channel_name: 'algemeen' },
          } as unknown as import('../../types/api').Card,
          cardContent: {
            channel_type: 'O',
            channel_display_name: 'Algemeen',
          } as unknown as import('../../types/api').CardContent,
        }) },
        global: { plugins },
      });
      expect(withCard.findComponent(SendButton).props('channelTarget')).toEqual({
        kind: 'channel',
        name: 'Algemeen',
      });

      // Without the content the card's own slug still names the channel, so
      // the option never goes unlabelled while the query is in flight.
      const loading = mount(ReplyComposer, {
        props: { target: cardTarget('c-1b', {
          card: {
            id: 'c-1b',
            source: 'mattermost',
            source_data: { channel_id: 'ch1', channel_type: 'O', channel_name: 'algemeen' },
          } as unknown as import('../../types/api').Card,
        }) },
        global: { plugins },
      });
      expect(loading.findComponent(SendButton).props('channelTarget')).toEqual({
        kind: 'channel',
        name: 'algemeen',
      });

      const withoutCard = mount(ReplyComposer, {
        props: { target: cardTarget('c-2') },
        global: { plugins },
      });
      expect(withoutCard.findComponent(SendButton).props('channelTarget')).toBe(null);
    });

    it('disables the channel option for a non-Mattermost card', () => {
      const { plugins } = createWrapper();
      const wrapper = mount(ReplyComposer, {
        props: { target: cardTarget('c-3', {
          card: { id: 'c-3', source: 'other', source_data: null } as unknown as
            import('../../types/api').Card,
        }) },
        global: { plugins },
      });
      expect(wrapper.findComponent(SendButton).props('channelTarget')).toBe(null);
    });

    // The option is gated on channel_id, which is what the backend posts to
    // (409 without one). A card can carry a slug without an id and the other
    // way round, and neither may be answered with the wrong affordance.
    it('disables the channel option for a card with a slug but no channel id', () => {
      const { plugins } = createWrapper();
      const wrapper = mount(ReplyComposer, {
        props: { target: cardTarget('c-4', {
          card: {
            id: 'c-4',
            source: 'mattermost',
            source_data: { channel_id: '', channel_type: 'O', channel_name: 'algemeen' },
          } as unknown as import('../../types/api').Card,
        }) },
        global: { plugins },
      });
      expect(wrapper.findComponent(SendButton).props('channelTarget')).toBe(null);
    });

    it('offers the channel option for a card with an id but no name yet', () => {
      const { plugins } = createWrapper();
      const wrapper = mount(ReplyComposer, {
        props: { target: cardTarget('c-5', {
          card: {
            id: 'c-5',
            source: 'mattermost',
            source_data: { channel_id: 'ch1', channel_type: 'O', channel_name: '' },
          } as unknown as import('../../types/api').Card,
        }) },
        global: { plugins },
      });
      expect(wrapper.findComponent(SendButton).props('channelTarget')).toEqual({
        kind: 'channel',
        name: '',
      });
    });

    // The reset is only wired into the success paths (fire's post-mutateAsync
    // block, handleSchedule's onSuccess); these prove a failure does NOT reset
    // it, which a future refactor (e.g. moving the reset into a `finally`)
    // could silently break.
    it('keeps the channel choice after a failed send', async () => {
      replyMutateAsync.mockRejectedValueOnce(new Error('boom'));
      const { plugins } = createWrapper();
      const wrapper = mount(ReplyComposer, {
        props: { target: cardTarget('c-1') },
        global: { plugins },
      });
      await typeIntoEditor(wrapper, 'hallo');
      await wrapper.findComponent(SendButton).vm.$emit('update:destination', 'channel');
      await wrapper.findComponent(SendButton).find('button').trigger('click');
      await flushPromises();

      expect(wrapper.findComponent(SendButton).props('destination')).toBe('channel');
    });

    it('keeps the channel choice after a failed schedule', async () => {
      createScheduledMutateAsync.mockRejectedValueOnce(new Error('boom'));
      const { plugins } = createWrapper();
      const wrapper = mount(ReplyComposer, {
        props: { target: cardTarget('c-1') },
        global: { plugins },
      });
      await typeIntoEditor(wrapper, 'hallo');
      await wrapper.findComponent(SendButton).vm.$emit('update:destination', 'channel');
      wrapper.findComponent(SendButton).props('onSchedule')({
        iso: '2026-08-14T09:00:00Z',
        abortOnThreadChange: false,
        markCardDoneOnSend: false,
      });
      await flushPromises();

      expect(wrapper.findComponent(SendButton).props('destination')).toBe('channel');
    });

    // Editing a queued post continues that post's own choice rather than
    // resetting to the per-compose default.
    it('restores a channel-destined queued post\'s destination on edit', async () => {
      cancelScheduledMutate.mockImplementation((_id, opts) => {
        (opts as { onSuccess?: () => void })?.onSuccess?.();
      });
      const { plugins } = createWrapper();
      const wrapper = mount(ReplyComposer, {
        props: { target: cardTarget('c-1', {
          card: {
            id: 'c-1',
            source: 'mattermost',
            source_data: {
              channel_id: 'ch1',
              channel_type: 'O',
              channel_name: 'algemeen',
              channel_display_name: 'Algemeen',
            },
          } as unknown as import('../../types/api').Card,
        }) },
        global: { plugins },
      });
      await wrapper.findComponent({ name: 'ScheduledStrip' }).vm.$emit('edit', {
        id: 'sp-1',
        content: 'hallo daar',
        files: [],
        destination: 'channel',
      });
      await flushPromises();

      expect(wrapper.findComponent(SendButton).props('destination')).toBe('channel');
    });

    it('falls back to thread when the queued post was channel-destined but the card lost its channel', async () => {
      cancelScheduledMutate.mockImplementation((_id, opts) => {
        (opts as { onSuccess?: () => void })?.onSuccess?.();
      });
      const { plugins } = createWrapper();
      const wrapper = mount(ReplyComposer, {
        props: { target: cardTarget('c-1') },
        global: { plugins },
      });
      await wrapper.findComponent({ name: 'ScheduledStrip' }).vm.$emit('edit', {
        id: 'sp-2',
        content: 'hallo daar',
        files: [],
        destination: 'channel',
      });
      await flushPromises();

      expect(wrapper.findComponent(SendButton).props('destination')).toBe('thread');
    });
  });

  // "Markeer kaart als voltooid na verzenden" used to reach the scheduled path
  // only: ticking it and pressing "Verzend" left the card open, silently.
  describe('mark the card done on send', () => {
    function mattermostCard(over: Record<string, unknown> = {}) {
      return {
        id: 'c-1',
        source: 'mattermost',
        track: 'todo',
        completed_at: null,
        source_data: { channel_id: 'ch1', channel_type: 'O', channel_name: 'algemeen' },
        ...over,
      } as unknown as import('../../types/api').Card;
    }

    function mountWithCard(card: import('../../types/api').Card | null = mattermostCard()) {
      const { plugins } = createWrapper();
      return mount(ReplyComposer, {
        props: { target: cardTarget('c-1', { card }) },
        global: { plugins },
      });
    }

    async function tickAndSend(wrapper: ReturnType<typeof mount>) {
      await typeIntoEditor(wrapper, 'hallo');
      await wrapper.findComponent(SendButton).vm.$emit('update:markDoneOnSend', true);
      await wrapper.findComponent(SendButton).find('button').trigger('click');
      await flushPromises();
    }

    it('completes the card and schedules the same cleanup the Voltooi button does', async () => {
      const wrapper = mountWithCard();
      await tickAndSend(wrapper);

      expect(patchCardMutate).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'c-1', completed_at: expect.any(String) }),
      );
      expect(scheduleCleanupNotification).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Voltooid' }),
      );
    });

    it('says "Gelezen" for a reading-list card', async () => {
      const wrapper = mountWithCard(mattermostCard({ track: 'reading_list' }));
      await tickAndSend(wrapper);

      expect(scheduleCleanupNotification).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Gelezen' }),
      );
    });

    it('leaves the card alone when the box is not ticked', async () => {
      const wrapper = mountWithCard();
      await typeIntoEditor(wrapper, 'hallo');
      await wrapper.findComponent(SendButton).find('button').trigger('click');
      await flushPromises();

      expect(replyMutateAsync).toHaveBeenCalled();
      expect(patchCardMutate).not.toHaveBeenCalled();
      expect(scheduleCleanupNotification).not.toHaveBeenCalled();
    });

    // The two negatives the ordering exists for. The completion sits INSIDE
    // fire() and AFTER its await, so an undone send never reaches it and a
    // failed one throws before it. Moving either way retracts a Mattermost
    // save the user never asked to lose.
    it('never completes the card when the send is undone', async () => {
      delayedSendImpl = (args) => args.onCancel?.();
      const wrapper = mountWithCard();
      await tickAndSend(wrapper);

      expect(replyMutateAsync).not.toHaveBeenCalled();
      expect(patchCardMutate).not.toHaveBeenCalled();
      expect(scheduleCleanupNotification).not.toHaveBeenCalled();
    });

    it('never completes the card when the send fails', async () => {
      replyMutateAsync.mockRejectedValueOnce(new Error('boom'));
      const wrapper = mountWithCard();
      await tickAndSend(wrapper);

      expect(patchCardMutate).not.toHaveBeenCalled();
      expect(scheduleCleanupNotification).not.toHaveBeenCalled();
    });

    // Mirrors CardActions' wasNotDone guard: a second cleanup would queue a
    // second Mattermost unsave for a card that is already on its way out.
    it('does not complete a card that is already completed', async () => {
      const wrapper = mountWithCard(mattermostCard({ completed_at: '2026-08-15T10:00:00Z' }));
      await tickAndSend(wrapper);

      expect(replyMutateAsync).toHaveBeenCalled();
      expect(patchCardMutate).not.toHaveBeenCalled();
      expect(scheduleCleanupNotification).not.toHaveBeenCalled();
    });

    it('sends normally when there is no card to complete', async () => {
      const wrapper = mountWithCard(null);
      await tickAndSend(wrapper);

      expect(replyMutateAsync).toHaveBeenCalled();
      expect(patchCardMutate).not.toHaveBeenCalled();
    });

    it('carries the tick into a scheduled post', async () => {
      const wrapper = mountWithCard();
      await typeIntoEditor(wrapper, 'hallo');
      await wrapper.findComponent(SendButton).vm.$emit('update:markDoneOnSend', true);
      wrapper.findComponent(SendButton).props('onSchedule')({
        iso: '2026-08-14T09:00:00Z',
        abortOnThreadChange: false,
        markCardDoneOnSend: true,
      });

      expect(createScheduledMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ markCardDoneOnSend: true }),
      );
    });

    it('unticks the box after a send', async () => {
      const wrapper = mountWithCard();
      await tickAndSend(wrapper);

      const newReplyBtn = wrapper.findAll('button').find((b) => /nieuw antwoord/i.test(b.text()));
      await newReplyBtn?.trigger('click');
      expect(wrapper.findComponent(SendButton).props('markDoneOnSend')).toBe(false);
    });

    it('unticks the box after a successful schedule', async () => {
      const wrapper = mountWithCard();
      await typeIntoEditor(wrapper, 'hallo');
      await wrapper.findComponent(SendButton).vm.$emit('update:markDoneOnSend', true);
      wrapper.findComponent(SendButton).props('onSchedule')({
        iso: '2026-08-14T09:00:00Z',
        abortOnThreadChange: false,
        markCardDoneOnSend: true,
      });
      await flushPromises();

      expect(wrapper.findComponent(SendButton).props('markDoneOnSend')).toBe(false);
    });

    it('keeps the tick after a failed send', async () => {
      replyMutateAsync.mockRejectedValueOnce(new Error('boom'));
      const wrapper = mountWithCard();
      await tickAndSend(wrapper);

      expect(wrapper.findComponent(SendButton).props('markDoneOnSend')).toBe(true);
    });

    it('keeps the tick after a failed schedule', async () => {
      createScheduledMutateAsync.mockRejectedValueOnce(new Error('boom'));
      const wrapper = mountWithCard();
      await typeIntoEditor(wrapper, 'hallo');
      await wrapper.findComponent(SendButton).vm.$emit('update:markDoneOnSend', true);
      wrapper.findComponent(SendButton).props('onSchedule')({
        iso: '2026-08-14T09:00:00Z',
        abortOnThreadChange: false,
        markCardDoneOnSend: true,
      });
      await flushPromises();

      expect(wrapper.findComponent(SendButton).props('markDoneOnSend')).toBe(true);
    });

    // The row carries mark_card_done_on_send, so editing a queued post can
    // continue its own choice rather than the per-compose default.
    it('restores the value a queued post was saved with on edit', async () => {
      cancelScheduledMutate.mockImplementation((_id, opts) => {
        (opts as { onSuccess?: () => void })?.onSuccess?.();
      });
      const wrapper = mountWithCard();
      await wrapper.findComponent({ name: 'ScheduledStrip' }).vm.$emit('edit', {
        id: 'sp-1',
        content: 'hallo daar',
        files: [],
        destination: 'thread',
        mark_card_done_on_send: true,
      });
      await flushPromises();

      expect(wrapper.findComponent(SendButton).props('markDoneOnSend')).toBe(true);
    });
  });
});
