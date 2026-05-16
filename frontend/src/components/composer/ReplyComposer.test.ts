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

// Mock ScheduledStripModal - not relevant for these tests
vi.mock('../scheduling/ScheduledStripModal.vue', () => ({
  default: defineComponent({
    name: 'ScheduledStripModal',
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
vi.mock('../../api/hooks', () => ({
  useCreateReply: () => ({
    mutateAsync: vi.fn().mockResolvedValue({ post_id: 'p-x', created_at: 1 }),
  }),
}));

vi.mock('../../api/outgoingPosts', () => ({
  useCreateScheduled: () => ({ mutate: vi.fn() }),
  useCancelScheduled: () => ({ mutate: vi.fn() }),
  useDraft: () => ({
    isLoading: { value: false },
    data: { value: null },
  }),
  useSaveDraft: () => ({
    mutate: vi.fn(),
    isPending: { value: false },
  }),
}));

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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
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
});
