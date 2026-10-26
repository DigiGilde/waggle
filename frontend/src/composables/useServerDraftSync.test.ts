import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref, type Ref } from 'vue';

import type { Draft, OutgoingFile } from '../types/api';
import { useDraft, useSaveDraft } from '../api/outgoingPosts';
import { useServerDraftSync } from './useServerDraftSync';

vi.mock('../api/outgoingPosts', () => ({
  useDraft: vi.fn(),
  useSaveDraft: vi.fn(),
  useDeleteDraft: vi.fn(() => ({ mutate: vi.fn() })),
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
