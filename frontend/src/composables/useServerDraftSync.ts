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
import { computed, onUnmounted, ref, watch, type Ref } from 'vue';

import { ApiError } from '../api/client';
import type { Draft, OutgoingFile } from '../types/api';
import {
  useCreatePostvakReplyDraft,
  useDeleteDraft,
  useDeletePostvakReplyDraft,
  useDraft,
  usePostvakReplyDraft,
  useSaveDraft,
  useUpdatePostvakReplyDraft,
  type PostvakReplyDraftTarget,
} from '../api/outgoingPosts';

const DEBOUNCE_MS = 500;

/** Where the concept is stored: on a card, or as one of the concepts of a
 *  Postvak thread - the one with `draftId`, else the thread's newest. */
export type DraftOwner =
  | { cardId: string }
  | { reply: PostvakReplyDraftTarget; draftId: string | null };

interface SaveCallbacks {
  /** The save has left the queue: from here on it is a request under way. */
  onStart: () => void;
  onSuccess: (data: Draft) => void;
  onError: (err: Error) => void;
}

function useDraftEndpoint(owner: DraftOwner) {
  if ('cardId' in owner) {
    const save = useSaveDraft();
    const del = useDeleteDraft();
    return {
      query: useDraft(owner.cardId),
      isPending: save.isPending,
      save: (content: string, fileRefs: string[], cb: SaveCallbacks) => {
        cb.onStart();
        save.mutate({ cardId: owner.cardId, content, fileRefs }, cb);
      },
      saveOnLeave: (content: string, fileRefs: string[], cb: SaveCallbacks) => {
        cb.onStart();
        save.mutate({ cardId: owner.cardId, content, fileRefs, keepalive: true }, cb);
      },
      remove: () => del.mutate(owner.cardId),
    };
  }
  return useReplyDraftEndpoint(owner.reply, owner.draftId);
}

/** A Postvak concept is addressed by id: given, found as the thread's newest,
 *  or created by the first save. Saves run one after another, so a keystroke
 *  during the first create cannot start a second concept. */
function useReplyDraftEndpoint(target: PostvakReplyDraftTarget, draftId: string | null) {
  const query = usePostvakReplyDraft(target, draftId);
  const create = useCreatePostvakReplyDraft();
  const update = useUpdatePostvakReplyDraft();
  const del = useDeletePostvakReplyDraft();
  let id = draftId;
  // From the first load only, like the text: a reload after a send or discard
  // can name another concept of the thread, whose text this composer never had.
  let adopted = draftId !== null;
  watch(
    [() => query.isLoading.value, () => query.data.value],
    () => {
      if (adopted || query.isLoading.value) return;
      adopted = true;
      if (query.data.value) id = query.data.value.id;
    },
    { immediate: true },
  );
  let queue: Promise<unknown> = Promise.resolve();

  async function write(
    content: string,
    fileRefs: string[],
    keepalive = false,
  ): Promise<Draft> {
    if (id) {
      try {
        return await update.mutateAsync({ id, target, content, fileRefs, keepalive });
      } catch (err) {
        // Thrown away elsewhere (Concepten) while still being typed here: what is
        // typed now becomes a new concept rather than being lost.
        if (!(err instanceof ApiError && err.status === 404)) throw err;
      }
    }
    const created = await create.mutateAsync({ target, content, fileRefs, keepalive });
    id = created.id;
    return created;
  }

  return {
    query,
    isPending: computed(() => create.isPending.value || update.isPending.value),
    save: (content: string, fileRefs: string[], cb: SaveCallbacks) => {
      queue = queue
        .then(() => {
          cb.onStart();
          return write(content, fileRefs);
        })
        .then(cb.onSuccess, cb.onError);
    },
    // Past the queue: a page that is going away never sees an earlier save
    // answer. Behind a first create that leaves a second concept, the newest
    // of the two complete.
    saveOnLeave: (content: string, fileRefs: string[], cb: SaveCallbacks) => {
      cb.onStart();
      const saved = write(content, fileRefs, true).then(cb.onSuccess, cb.onError);
      queue = Promise.all([queue, saved]);
    },
    remove: () => {
      queue = queue
        .then(() => {
          const gone = id;
          id = null;
          return gone ? del.mutateAsync(gone) : undefined;
        })
        .catch(() => {});
    },
  };
}

export interface UseServerDraftSyncReturn {
  savedAt: Ref<string | null>;
  isPending: Ref<boolean>;
  error: Ref<string | null>;
  /** The draft was consumed (sent/scheduled and deleted server-side): drop any
   * pending save and re-baseline on empty, so the clear() that follows cannot
   * resurrect an empty draft row. */
  markConsumed: () => void;
  /** Delete the stored concept, after any save still on its way. */
  remove: () => void;
}

export function useServerDraftSync(
  owner: DraftOwner,
  text: Ref<string>,
  onLoadedFromServer: (content: string) => void,
  fileRefs: Ref<string[]> = ref([]),
  onFilesLoaded: (files: OutgoingFile[]) => void = () => {},
): UseServerDraftSyncReturn {
  const endpoint = useDraftEndpoint(owner);
  const draftQuery = endpoint.query;
  const savedAt = ref<string | null>(null);
  const error = ref<string | null>(null);
  let debounceRef: ReturnType<typeof setTimeout> | null = null;
  let initialLoadApplied = false;
  let lastSaved = '';
  let lastSavedRefs = '';
  let pending: { content: string; refsKey: string; refs: string[] } | null = null;

  function persistPending(leaving = false): void {
    debounceRef = null;
    if (pending === null) return;
    const mine = pending;
    const { content, refsKey, refs } = mine;
    const save = leaving ? endpoint.saveOnLeave : endpoint.save;
    save(content, [...refs], {
      onStart: () => {
        if (pending === mine) pending = null;
      },
      onSuccess: (data) => {
        lastSaved = content;
        lastSavedRefs = refsKey;
        savedAt.value = data.updated_at;
        error.value = null;
      },
      onError: (err) => {
        error.value = err instanceof ApiError ? err.message : 'Opslaan mislukt';
      },
    });
  }

  function scheduleSave(): void {
    if (!initialLoadApplied) return;
    const refs = fileRefs.value;
    const refsKey = refs.join(',');
    // A PUT with an incomplete file_refs list deletes the omitted files from disk
    // (upsert_draft reconciles), so always send the FULL current list, and save when
    // either the text or the attachments changed.
    if (debounceRef !== null) window.clearTimeout(debounceRef);
    debounceRef = null;
    pending = null;
    if (text.value === lastSaved && refsKey === lastSavedRefs) return;
    pending = { content: text.value, refsKey, refs };
    debounceRef = window.setTimeout(() => persistPending(), DEBOUNCE_MS);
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

  // A reload or a closed tab unmounts nothing. Also covers a save that is past
  // its debounce but still queued behind another.
  function saveBeforeLeaving(): void {
    if (debounceRef !== null) window.clearTimeout(debounceRef);
    persistPending(true);
  }
  window.addEventListener('pagehide', saveBeforeLeaving);

  onUnmounted(() => {
    window.removeEventListener('pagehide', saveBeforeLeaving);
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
    isPending: endpoint.isPending,
    error,
    markConsumed,
    remove: endpoint.remove,
  };
}
