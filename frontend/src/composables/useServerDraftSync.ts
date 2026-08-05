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
import type { OutgoingFile } from '../types/api';
import { useDraft, useSaveDraft } from '../api/outgoingPosts';

const DEBOUNCE_MS = 500;

export interface UseServerDraftSyncReturn {
  savedAt: Ref<string | null>;
  isPending: Ref<boolean>;
  error: Ref<string | null>;
  /** The draft was consumed (sent/scheduled and deleted server-side): drop any
   * pending save and re-baseline on empty, so the clear() that follows cannot
   * resurrect an empty draft row. */
  markConsumed: () => void;
}

export function useServerDraftSync(
  cardId: string,
  text: Ref<string>,
  onLoadedFromServer: (content: string) => void,
  fileRefs: Ref<string[]> = ref([]),
  onFilesLoaded: (files: OutgoingFile[]) => void = () => {},
): UseServerDraftSyncReturn {
  const draftQuery = useDraft(cardId);
  const saveMut = useSaveDraft();
  const savedAt = ref<string | null>(null);
  const error = ref<string | null>(null);
  let debounceRef: ReturnType<typeof setTimeout> | null = null;
  let initialLoadApplied = false;
  let lastSaved = '';
  let lastSavedRefs = '';
  let pending: { content: string; refsKey: string; refs: string[] } | null = null;

  function persistPending(): void {
    if (pending === null) return;
    const { content, refsKey, refs } = pending;
    pending = null;
    saveMut.mutate(
      { cardId, content, fileRefs: [...refs] },
      {
        onSuccess: (data) => {
          lastSaved = content;
          lastSavedRefs = refsKey;
          savedAt.value = data.updated_at;
          error.value = null;
        },
        onError: (err) => {
          error.value = err instanceof ApiError ? err.message : 'Opslaan mislukt';
        },
      },
    );
  }

  function scheduleSave(): void {
    if (!initialLoadApplied) return;
    const refs = fileRefs.value;
    const refsKey = refs.join(',');
    // A PUT with an incomplete file_refs list deletes the omitted files from disk
    // (upsert_draft reconciles), so always send the FULL current list, and save when
    // either the text or the attachments changed.
    if (text.value === lastSaved && refsKey === lastSavedRefs) return;
    if (debounceRef !== null) window.clearTimeout(debounceRef);
    pending = { content: text.value, refsKey, refs };
    debounceRef = window.setTimeout(persistPending, DEBOUNCE_MS);
  }

  // On first successful load, if the server has content AND the editor is
  // empty, push it into the editor. We never overwrite typed content.
  watch(
    [() => draftQuery.isLoading.value, () => draftQuery.data.value],
    () => {
      if (initialLoadApplied) return;
      if (draftQuery.isLoading.value) return;
      initialLoadApplied = true;
      const loaded = draftQuery.data.value;
      const remote = loaded?.content ?? '';
      const remoteFiles = loaded?.files ?? [];
      if (remote && !text.value) {
        onLoadedFromServer(remote);
        lastSaved = remote;
        if (loaded) savedAt.value = loaded.updated_at;
      }
      // Restore parked attachments so they show in the composer and, crucially, so
      // lastSavedRefs matches the server. Without this the first keystroke saves an
      // empty file_refs list and the reconcile detaches (and reaps) the attachments.
      if (remoteFiles.length > 0) {
        onFilesLoaded(remoteFiles);
        if (loaded) savedAt.value ??= loaded.updated_at;
      }
      lastSavedRefs = remoteFiles.map((f) => f.ref).join(',');
    },
    { immediate: true },
  );

  function markConsumed(): void {
    if (debounceRef !== null) {
      window.clearTimeout(debounceRef);
      debounceRef = null;
    }
    pending = null;
    lastSaved = '';
    lastSavedRefs = '';
  }

  // Debounced save on every text OR attachment change (after initial load).
  watch([text, fileRefs], scheduleSave);

  onUnmounted(() => {
    // Flush a still-pending save so a modal close inside the 500ms debounce window
    // does not drop an edit - notably an attachment removal, which would otherwise
    // leave the draft row pointing at bytes already deleted from disk.
    if (debounceRef !== null) {
      window.clearTimeout(debounceRef);
      persistPending();
    }
  });

  return {
    savedAt,
    isPending: saveMut.isPending,
    error,
    markConsumed,
  };
}
