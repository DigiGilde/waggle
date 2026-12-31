import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref, type Ref } from 'vue';

import type { Draft, OutgoingFile } from '../types/api';
import {
  useCreatePostvakReplyDraft,
  useDraft,
  usePostvakReplyDraft,
  useSaveDraft,
  useUpdatePostvakReplyDraft,
} from '../api/outgoingPosts';
import { useServerDraftSync } from './useServerDraftSync';

vi.mock('../api/outgoingPosts', () => ({
  useDraft: vi.fn(),
  useSaveDraft: vi.fn(),
  useDeleteDraft: vi.fn(() => ({ mutate: vi.fn() })),
  usePostvakReplyDraft: vi.fn(),
  useCreatePostvakReplyDraft: vi.fn(),
  useUpdatePostvakReplyDraft: vi.fn(),
  useDeletePostvakReplyDraft: vi.fn(() => ({ mutateAsync: vi.fn() })),
}));

function makeDraft(over: Partial<Draft> = {}): Draft {
  return {
    card_id: 'c-1',
    content: '',
    files: [],
    updated_at: '2026-07-12T10:00:00Z',
    ...over,
  };
}

function stubDraftQuery(data: Draft | null): void {
  (useDraft as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
    isLoading: ref(false),
    data: ref(data),
  });
}

function stubSaveMut(mutate: ReturnType<typeof vi.fn>): void {
  (useSaveDraft as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
    mutate,
    isPending: ref(false),
  });
}

/** Mount the composable inside a throwaway component so onUnmounted runs on unmount. */
function mountSync(args: {
  text: Ref<string>;
  fileRefs: Ref<string[]>;
  onLoaded?: (c: string) => void;
  onFilesLoaded?: (f: OutgoingFile[]) => void;
}) {
  const Comp = defineComponent({
    setup() {
      useServerDraftSync(
        { cardId: 'c-1' },
        args.text,
        args.onLoaded ?? (() => {}),
        args.fileRefs,
        args.onFilesLoaded ?? (() => {}),
      );
      return () => null;
    },
  });
  return mount(Comp);
}

describe('useServerDraftSync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('rehydrates parked attachments from the loaded draft', async () => {
    const files: OutgoingFile[] = [{ ref: 'r-1', name: 'a.txt', mime: 'text/plain', size: 3 }];
    stubDraftQuery(makeDraft({ content: 'hi', files }));
    stubSaveMut(vi.fn());
    const onFilesLoaded = vi.fn();

    mountSync({ text: ref(''), fileRefs: ref([]), onFilesLoaded });
    await flushPromises();

    expect(onFilesLoaded).toHaveBeenCalledWith(files);
  });

  it('does not wipe attachments: a text edit after reload saves the FULL ref list', async () => {
    const files: OutgoingFile[] = [{ ref: 'r-1', name: 'a.txt', mime: 'text/plain', size: 3 }];
    stubDraftQuery(makeDraft({ content: 'hi', files }));
    const mutate = vi.fn();
    stubSaveMut(mutate);

    const text = ref('');
    // The composer seeds the editor + doneRefs from the loaded draft; mimic that.
    const fileRefs = ref<string[]>([]);
    mountSync({
      text,
      fileRefs,
      onLoaded: (c) => {
        text.value = c;
      },
      onFilesLoaded: () => {
        fileRefs.value = ['r-1'];
      },
    });
    await flushPromises();

    // No save yet: nothing changed relative to the server truth.
    expect(mutate).not.toHaveBeenCalled();

    text.value = 'hi there';
    await flushPromises();
    vi.advanceTimersByTime(600);

    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).toMatchObject({ cardId: 'c-1', fileRefs: ['r-1'] });
  });

  it('flushes a pending save on unmount instead of dropping it', async () => {
    stubDraftQuery(makeDraft({ content: 'hi' }));
    const mutate = vi.fn();
    stubSaveMut(mutate);

    const text = ref('');
    const wrapper = mountSync({
      text,
      fileRefs: ref([]),
      onLoaded: (c) => {
        text.value = c;
      },
    });
    await flushPromises();

    text.value = 'edited';
    await flushPromises(); // schedules the debounced save (not yet fired)
    expect(mutate).not.toHaveBeenCalled();

    wrapper.unmount(); // unmount inside the debounce window
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).toMatchObject({ content: 'edited' });
  });

  it('markConsumed drops the pending save so a clear after send cannot resurrect the draft', async () => {
    stubDraftQuery(makeDraft({ content: 'hi' }));
    const mutate = vi.fn();
    stubSaveMut(mutate);

    const text = ref('');
    let sync!: ReturnType<typeof useServerDraftSync>;
    const Comp = defineComponent({
      setup() {
        sync = useServerDraftSync({ cardId: 'c-1' }, text, (c) => {
          text.value = c;
        });
        return () => null;
      },
    });
    const wrapper = mount(Comp);
    await flushPromises();

    text.value = 'hi there';
    await flushPromises(); // debounced save armed, not yet fired
    sync.markConsumed(); // the send consumed and deleted the server draft
    text.value = ''; // draft.clear()
    await flushPromises();
    vi.advanceTimersByTime(600);
    expect(mutate).not.toHaveBeenCalled();

    // The unmount flush must not resurrect it either.
    wrapper.unmount();
    expect(mutate).not.toHaveBeenCalled();
  });
});

describe('useServerDraftSync when the page goes away', () => {
  const target = {
    accountId: 'a-1',
    channelId: 'ch-1',
    rootId: 'root-1',
    channelType: null,
    channelDisplayName: null,
    teamDisplayName: null,
  };
  const create = vi.fn();
  const update = vi.fn();

  function mountReply(stored: Draft | null) {
    vi.mocked(usePostvakReplyDraft).mockReturnValue({
      isLoading: ref(false),
      data: ref(stored),
    } as never);
    vi.mocked(useCreatePostvakReplyDraft).mockReturnValue({
      mutateAsync: create,
      isPending: ref(false),
    } as never);
    vi.mocked(useUpdatePostvakReplyDraft).mockReturnValue({
      mutateAsync: update,
      isPending: ref(false),
    } as never);
    const text = ref('');
    let sync!: ReturnType<typeof useServerDraftSync>;
    const wrapper = mount(
      defineComponent({
        setup() {
          sync = useServerDraftSync({ reply: target, draftId: null }, text, (c) => {
            text.value = c;
          });
          return () => null;
        },
      }),
    );
    return { text, wrapper, sync };
  }

  async function type(text: Ref<string>, value: string): Promise<void> {
    text.value = value;
    await flushPromises();
  }

  function leavePage(): void {
    window.dispatchEvent(new Event('pagehide'));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    create.mockResolvedValue(makeDraft({ id: 'd-1' }));
    update.mockResolvedValue(makeDraft({ id: 'd-1' }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it('saves a new reply still inside the debounce, once, in a request that outlives the page', async () => {
    const { text, wrapper } = mountReply(null);
    await type(text, 'laatste woorden');

    leavePage();
    await flushPromises();
    vi.advanceTimersByTime(600);
    await flushPromises();
    wrapper.unmount();
    await flushPromises();

    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toMatchObject({ content: 'laatste woorden', keepalive: true });
    expect(update).not.toHaveBeenCalled();
  });

  it('writes to the concept that is already stored', async () => {
    const { text, wrapper } = mountReply(makeDraft({ id: 'd-1', content: 'eerste' }));
    await type(text, 'eerste en tweede');

    leavePage();
    await flushPromises();

    expect(create).not.toHaveBeenCalled();
    expect(update.mock.calls.map(([a]) => a)).toMatchObject([
      { id: 'd-1', content: 'eerste en tweede', keepalive: true },
    ]);
    wrapper.unmount();
  });

  it('does not wait for an earlier save that is still under way', async () => {
    create.mockReturnValueOnce(new Promise(() => {}));
    const { text, wrapper } = mountReply(null);
    await type(text, 'eerste');
    vi.advanceTimersByTime(600);
    await flushPromises();
    // Past its own debounce, but queued behind the first.
    await type(text, 'eerste en tweede');
    vi.advanceTimersByTime(600);
    await flushPromises();
    expect(create).toHaveBeenCalledTimes(1);

    leavePage();
    await flushPromises();

    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0]).toMatchObject({ content: 'eerste en tweede', keepalive: true });
    wrapper.unmount();
  });

  it('drops a save whose text was taken back before it went out', async () => {
    const { text, wrapper } = mountReply(null);
    await type(text, 'h');
    await type(text, '');

    leavePage();
    vi.advanceTimersByTime(600);
    await flushPromises();
    wrapper.unmount();
    await flushPromises();

    expect(create).not.toHaveBeenCalled();
  });

  it('writes nothing when everything is saved, sent or closed', async () => {
    const { text, wrapper, sync } = mountReply(null);
    leavePage();
    await type(text, 'bewaard');
    vi.advanceTimersByTime(600);
    await flushPromises();
    expect(create).toHaveBeenCalledTimes(1);
    leavePage();

    await type(text, 'verstuurd');
    sync.markConsumed();
    leavePage();

    wrapper.unmount();
    leavePage();
    await flushPromises();
    expect(create).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
  });
});
