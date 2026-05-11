/**
 * Mirror typed text to the server draft endpoint with a 500ms debounce.
 *
 * Loads any existing server-side draft on mount; if the server has content
 * and the local editor is currently empty, the loaded content is published
 * via `onLoadedFromServer` so the parent can populate the editor.
 *
 * Independent of useReplyDraft (LocalStorage): both write the same content.
 * If the server-side mirror fails (offline, server down), the LocalStorage
 * copy survives and the next successful PUT reconciles.
 */
import { onUnmounted, ref, watch, type Ref } from 'vue';

import { ApiError } from '../api/client';
import { useDraft, useSaveDraft } from '../api/outgoingPosts';

const DEBOUNCE_MS = 500;

export interface UseServerDraftSyncReturn {
  savedAt: Ref<string | null>;
  isPending: Ref<boolean>;
  error: Ref<string | null>;
}

export function useServerDraftSync(
  cardId: string,
  text: Ref<string>,
  onLoadedFromServer: (content: string) => void,
): UseServerDraftSyncReturn {
  const draftQuery = useDraft(cardId);
  const saveMut = useSaveDraft();
  const savedAt = ref<string | null>(null);
  const error = ref<string | null>(null);
  let debounceRef: ReturnType<typeof setTimeout> | null = null;
  let initialLoadApplied = false;
  let lastSaved = '';

  // On first successful load, if the server has content AND the editor is
  // empty, push it into the editor. We never overwrite typed content.
  watch(
    [() => draftQuery.isLoading.value, () => draftQuery.data.value],
    () => {
      if (initialLoadApplied) return;
      if (draftQuery.isLoading.value) return;
      initialLoadApplied = true;
      const remote = draftQuery.data.value?.content ?? '';
      if (remote && !text.value) {
        onLoadedFromServer(remote);
        lastSaved = remote;
        if (draftQuery.data.value) savedAt.value = draftQuery.data.value.updated_at;
      }
    },
    { immediate: true },
  );

  // Debounced save on every text change (after initial load).
  watch(text, (next) => {
    if (!initialLoadApplied) return;
    if (next === lastSaved) return;
    if (debounceRef !== null) window.clearTimeout(debounceRef);
    debounceRef = window.setTimeout(() => {
      saveMut.mutate(
        { cardId, content: next, fileRefs: [] },
        {
          onSuccess: (data) => {
            lastSaved = next;
            savedAt.value = data.updated_at;
            error.value = null;
          },
          onError: (err) => {
            error.value = err instanceof ApiError ? err.message : 'Opslaan mislukt';
          },
        },
      );
    }, DEBOUNCE_MS);
  });

  onUnmounted(() => {
    if (debounceRef !== null) window.clearTimeout(debounceRef);
  });

  return {
    savedAt,
    isPending: saveMut.isPending,
    error,
  };
}
