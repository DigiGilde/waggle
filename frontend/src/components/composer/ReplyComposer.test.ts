// frontend/src/components/composer/ReplyComposer.test.ts
import { VueQueryPlugin, QueryClient } from '@tanstack/vue-query';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

import ReplyComposer from './ReplyComposer.vue';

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

// Captured extraExtensions passed to MarkdownEditor so we can assert the
// mention extension is wired without booting ProseMirror.
let capturedExtraExtensions: unknown[] = [];

// Mock MarkdownEditor as a plain <textarea> so tests can drive onChange
// without ProseMirror/jsdom integration quirks.
vi.mock('./MarkdownEditor.vue', () => ({
  default: defineComponent({
    name: 'MarkdownEditor',
    props: ['value', 'onChange', 'onKeyDown', 'placeholder', 'readOnly', 'extraExtensions'],
    setup(props) {
      capturedExtraExtensions = props.extraExtensions ?? [];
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
    data: { value: null },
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
    saveDraftMutate.mockClear();
    replyMutateAsync.mockReset().mockResolvedValue({ post_id: 'p-x', created_at: 1 });
    deleteDraftMutateAsync.mockReset().mockResolvedValue(undefined);
    _resetPendingDraftsForTests();
    _resetDelayedDiscardForTests();
    _resetToastsForTests();
    uploadImpl = async () => ({ ref: 'r-1', name: 'a', size: 1, mime: 'text/plain' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    _resetDelayedDiscardForTests();
    _resetToastsForTests();
  });

  it('wires the mention-suggest extension into MarkdownEditor', () => {
    capturedExtraExtensions = [];
    const { plugins } = createWrapper();
    mount(ReplyComposer, {
      props: { cardId: 'c-1' },
      global: { plugins },
    });
    expect(capturedExtraExtensions.length).toBe(1);
    const ext = capturedExtraExtensions[0] as { name?: string };
    expect(ext.name).toBe('mentionSuggest');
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
    expect(chevron?.attributes('title')).toMatch(/mislukt/i);
    // The reason is wired to the button for assistive tech, not only the tooltip.
    const describedBy = chevron?.attributes('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(wrapper.find(`#${describedBy}`).text()).toMatch(/mislukt/i);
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

  function findDiscardButton(wrapper: ReturnType<typeof mount>) {
    return wrapper.find('nldd-icon-button[icon="trash"]');
  }

  it('weggooien clears the editor and deletes the draft only after the undo window', async () => {
    vi.useFakeTimers();
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-discard' },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'weg hiermee');
    await findDiscardButton(wrapper).trigger('click');

    const editor = wrapper.find('[data-testid="mock-editor"]').element as HTMLTextAreaElement;
    expect(editor.value).toBe('');
    expect(deleteDraftMutateAsync).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS);
    expect(deleteDraftMutateAsync).toHaveBeenCalledWith('c-discard');
  });

  it('typing during the undo window takes the discard back', async () => {
    vi.useFakeTimers();
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-discard-typing' },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'weg hiermee');
    await findDiscardButton(wrapper).trigger('click');
    await typeIntoEditor(wrapper, 'toch niet');

    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS * 2);
    expect(deleteDraftMutateAsync).not.toHaveBeenCalled();
    const editor = wrapper.find('[data-testid="mock-editor"]').element as HTMLTextAreaElement;
    expect(editor.value).toBe('toch niet');
  });

  it('keeps the discard button out of reach while a send is in flight', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-discard-sending' },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'gaat weg');
    expect(findDiscardButton(wrapper).attributes('disabled')).toBeUndefined();

    // Hang the reply so the composer stays in 'sending' instead of flipping to
    // the sent view, which is what happens during the real 10s undo window.
    replyMutateAsync.mockImplementationOnce(() => new Promise(() => {}));
    const sendBtn = wrapper.findAll('button').find((b) => /^verzend$/i.test(b.text().trim()));
    await sendBtn?.trigger('click');
    await flushPromises();

    // handleDiscard guards on this too, but an enabled control that does nothing
    // is the failure mode the disabled state exists to prevent.
    expect(findDiscardButton(wrapper).attributes('disabled')).toBeDefined();
  });

  it('undo restores the text and the parked attachments', async () => {
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-discard-undo' },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'met bijlage');
    await wrapper.find('[data-state]').trigger('drop', {
      dataTransfer: { files: [new File(['x'], 'nota.pdf', { type: 'application/pdf' })] },
    });
    await flushPromises();
    expect(wrapper.text()).toContain('nota.pdf');

    await findDiscardButton(wrapper).trigger('click');
    expect(wrapper.text()).not.toContain('nota.pdf');

    const toast = useToastList().value.find((t) => t.id === 'discard-card:c-discard-undo');
    expect(toast?.actionLabel).toBe('Ongedaan maken');
    toast?.onAction?.();
    await flushPromises();

    const editor = wrapper.find('[data-testid="mock-editor"]').element as HTMLTextAreaElement;
    expect(editor.value).toBe('met bijlage');
    expect(wrapper.text()).toContain('nota.pdf');
    expect(deleteDraftMutateAsync).not.toHaveBeenCalled();
  });

  it('weggooien cannot be undone by the debounced draft sync', async () => {
    // Regression guard for the send path's twin: clearing the editor re-arms
    // useServerDraftSync's 500ms debounce, which would PUT an empty draft and
    // resurrect the very row the delayed DELETE is about to remove.
    const { plugins } = createWrapper();
    const wrapper = mount(ReplyComposer, {
      props: { cardId: 'c-discard-resurrect' },
      global: { plugins },
    });

    await typeIntoEditor(wrapper, 'weg hiermee');
    await findDiscardButton(wrapper).trigger('click');

    // Real debounce: give a leftover timer ample time to (wrongly) fire.
    await new Promise((r) => setTimeout(r, 700));
    await flushPromises();
    const savesForCard = saveDraftMutate.mock.calls.filter(
      (c) => (c[0] as { cardId: string }).cardId === 'c-discard-resurrect',
    );
    expect(savesForCard).toEqual([]);
  });
});
