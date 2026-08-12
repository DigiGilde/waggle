// frontend/src/components/composer/ReplyComposer.test.ts
import { VueQueryPlugin, QueryClient } from '@tanstack/vue-query';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

import ReplyComposer from './ReplyComposer.vue';
import { setShortcutsEnabled } from '../../lib/shortcuts';

// Mock delayedSend to avoid transitive import of Toast.tsx (still React).
// Auto-fires the fire() callback immediately so tests don't need fake timers.
vi.mock('../../lib/delayedSend', () => ({
  scheduleDelayedSend: (args: {
    key: string;
    message: string;
    fire: () => Promise<unknown>;
    onCancel?: () => void;
    onError?: (err: unknown) => void;
  }) => {
    args.fire().catch(args.onError ?? (() => {}));
  },
  cancelDelayedSend: () => false,
  _resetDelayedSendForTests: () => {},
  SEND_UNDO_WINDOW_MS: 10_000,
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
    mounted() {
      (this.$props as { onReady?: (e: unknown) => void }).onReady?.(fakeEditor);
    },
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
vi.mock('../../api/hooks', () => ({
  useCreateReply: () => ({
    mutateAsync: replyMutateAsync,
  }),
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

vi.mock('../../api/outgoingPosts', () => ({
  useCreateScheduled: () => ({ mutate: vi.fn(), isPending: { value: false } }),
  useCancelScheduled: () => ({ mutate: vi.fn() }),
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
import { _resetToastsForTests, useToastList } from '../../components/toast/useToast';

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
    _resetPendingDraftsForTests();
    _resetDelayedDiscardForTests();
    _resetToastsForTests();
    seededServerDraft = null;
    uploadImpl = async () => ({ ref: 'r-1', name: 'a', size: 1, mime: 'text/plain' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    _resetDelayedDiscardForTests();
    _resetToastsForTests();
    setShortcutsEnabled(true);
  });

  // The fetcher and the account travel together: the avatar proxy 422s without
  // the account, which would silently degrade every row to initials.
  it('gives the editor a mention source carrying both the fetcher and the account', () => {
    capturedMentions = null;
    const { plugins } = createWrapper();
    mount(ReplyComposer, {
      props: { cardId: 'c-1', accountId: 'acc-1' },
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
      props: { cardId: 'c-1' },
      global: { plugins },
    });
    (wrapper.vm as unknown as { focus: () => void }).focus();
    expect(chainFocusSpy).toHaveBeenCalledOnce();
  });

  it('renders with a disabled Send button when empty', () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-1' },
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
      props: { cardId: 'c-1' },
      global: { plugins },
    });
    await typeIntoEditor(wrapper, 'hallo');
    const sendBtn = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
    expect(sendBtn?.attributes('disabled')).toBeUndefined();
  });

  it('Ctrl/Cmd+Shift+Enter opens the schedule popover from inside the editor', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-1' },
      global: { plugins },
    });
    await typeIntoEditor(wrapper, 'hallo');

    await wrapper.find('[data-testid="mock-editor"]').trigger('keydown', {
      key: 'Enter',
      ctrlKey: true,
      shiftKey: true,
    });

    const chevron = wrapper.findAll('button').find((b) => /inplannen voor later/i.test(
      b.attributes('aria-label') ?? '',
    ));
    expect(chevron?.attributes('aria-expanded')).toBe('true');
  });

  it('the schedule combination still works while the letter-shortcut setting is off', async () => {
    setShortcutsEnabled(false);
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-1' },
      global: { plugins },
    });
    await typeIntoEditor(wrapper, 'hallo');

    await wrapper.find('[data-testid="mock-editor"]').trigger('keydown', {
      key: 'Enter',
      ctrlKey: true,
      shiftKey: true,
    });

    const chevron = wrapper.findAll('button').find((b) => /inplannen voor later/i.test(
      b.attributes('aria-label') ?? '',
    ));
    expect(chevron?.attributes('aria-expanded')).toBe('true');
  });

  it('Ctrl/Cmd+Enter still sends, even with the schedule combination also wired', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-1' },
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
      props: { cardId: 'c-1' },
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
      props: { cardId: 'c-1' },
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
      props: { cardId: 'c-1' },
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
    const chevron = wrapper.findAll('button').find((b) => /inplannen voor later/i.test(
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
    expect(tooltip!.find('button').attributes('aria-label')).toBe('Inplannen voor later');
  });

  it('clicking nieuw antwoord resets the composer', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-1' },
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
      props: { cardId: 'c-resurrect' },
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
      props: { cardId: 'c-1' },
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
      props: { cardId: 'c-no-discard' },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'iets');

    expect(wrapper.find('nldd-icon-button[icon="trash"]').exists()).toBe(false);
  });

  it('writing content takes back a discard started from the Concepten list', async () => {
    vi.useFakeTimers();
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-discard-typing' },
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
    const editor = wrapper.find('[data-testid="mock-editor"]').element as HTMLTextAreaElement;
    expect(editor.value).toBe('toch niet');
  });

  it('emptying the reply cleans the concept up after the window, without a toast', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-empty' },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'toch maar niet');
    // Real debounce, so the draft is actually saved and savedAt is set.
    await new Promise((r) => setTimeout(r, 700));
    await flushPromises();

    vi.useFakeTimers();
    await typeIntoEditor(wrapper, '');

    // Silent: the user is mid-edit and did not ask for a message.
    expect(useToastList().value).toEqual([]);
    expect(deleteDraftMutateAsync).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS);
    expect(deleteDraftMutateAsync).toHaveBeenCalledWith('c-empty');
  });

  it('typing again inside that window keeps the concept', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-empty-undo' },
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
  });

  it('does not schedule a cleanup for the row a send already deleted', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-empty-after-send' },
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
    expect(deleteDraftMutateAsync).not.toHaveBeenCalled();
  });

  it('does not seed a concept that is inside its discard-undo window', async () => {
    seededServerDraft = { content: 'op weg naar buiten', files: [], updated_at: '2026-08-05T10:00:00Z' };
    scheduleDelayedDiscard({
      key: discardKeyFor({ id: 'd-2', card_id: 'c-discard-seed' }),
      fire: () => deleteDraftMutateAsync('c-discard-seed'),
    });

    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-discard-seed' },
      global: { plugins },
    });
    await flushPromises();

    // Reopening the card would otherwise show the concept the timer is about to
    // delete, and take its attachments down with it.
    const editor = wrapper.find('[data-testid="mock-editor"]').element as HTMLTextAreaElement;
    expect(editor.value).toBe('');
  });
});
