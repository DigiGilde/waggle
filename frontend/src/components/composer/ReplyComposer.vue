<!--
  Reply composer - Markdown editor + file uploads + draft sync + scheduled send.
  Orchestrates MarkdownEditor, SendButton, SavedIndicator, ScheduledStrip.
-->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';

import { useCreateReply } from '../../api/hooks';
import { useCancelScheduled, useCreateScheduled, useDeleteDraft } from '../../api/outgoingPosts';
import { api } from '../../api/client';
import type { MentionCandidate, MentionCandidatesResponse } from '../../types/api';
import {
  cancelDelayedDiscard,
  discardKeyFor,
  scheduleDelayedDiscard,
} from '../../lib/delayedDiscard';
import { cancelDelayedSend, scheduleDelayedSend } from '../../lib/delayedSend';
import { attemptKeyFor, clearAttemptKey, isDraftDiscarding } from '../../lib/pendingDrafts';
import { renderSafeMarkdown } from '../../lib/markdown';
import { toastBus } from '../toast';
import { useFileDropzone } from '../../composables/useFileDropzone';
import { useMessageComposer } from '../../composables/useMessageComposer';
import { useReplyDraft } from '../../composables/useReplyDraft';
import { useServerDraftSync } from '../../composables/useServerDraftSync';
import type { ScheduledPost } from '../../types/api';
import DiscardButton from './DiscardButton.vue';
import MessageEditor from './MessageEditor.vue';
import SavedIndicator from './SavedIndicator.vue';
import SendButton from './SendButton.vue';
import Hint from '../hints/Hint.vue';
import ScheduledStrip from '../scheduling/ScheduledStrip.vue';
import AttachmentChipList from '../attachments/AttachmentChipList.vue';
import AttachmentDropOverlay from '../attachments/AttachmentDropOverlay.vue';

type State = 'idle' | 'typing' | 'sending' | 'sent';

export interface ReplyComposerProps {
  cardId: string;
  disabled?: boolean;
  /** When the card is on the reading-list, the schedule-popover swaps
   * 'voltooid' wording for 'gelezen' on the auto-complete checkbox. */
  cardTrack?: 'inbox' | 'reading_list';
  /** MM account of the card; threaded to the mention autocomplete so it can
   * load candidate avatars via the account-scoped proxy. */
  accountId?: string | null;
  /** Tour coach-mark on the send button (the tour explains sending from here). */
  hintActive?: boolean;
  hintText?: string;
  hintSupportingText?: string;
}

interface SentSnapshot {
  message: string;
  attachments: { name: string; mime: string; ref: string }[];
  at: number;
}

const props = defineProps<ReplyComposerProps>();
const emit = defineEmits<{ hintClose: [reason: string] }>();

const draft = useReplyDraft(props.cardId);
// Attachment core (uploads + doneRefs/uploadingCount/erroredFiles + the
// aria-live attachmentStatus), shared with ComposeOverlay. doneRefs also feeds
// the draft sync so a bijlage survives a reload.
const composer = useMessageComposer();
const { files, seedDone, removeFile, retry, clear, doneRefs, uploadingCount, erroredFiles, attachmentStatus } =
  composer;

const state = ref<State>(draft.text.value ? 'typing' : 'idle');
const lastSent = ref<SentSnapshot | null>(null);
const errorMsg = ref<string | null>(null);
let sendingGuard = false;
const fileInputRef = ref<HTMLInputElement | null>(null);

// A ref to the shared editor so a vanished chip button can hand focus back.
const editorRef = ref<{ focus: () => void } | null>(null);

const { mutateAsync } = useCreateReply();
const createScheduled = useCreateScheduled();
const cancelScheduled = useCancelScheduled();
const deleteDraft = useDeleteDraft();

// @-mention autocomplete. Resolve through the query-cache so repeated `@`
// triggers in one session (1s staleTime) skip extra MM round-trips.
const queryClient = useQueryClient();
async function fetchMentionCandidates(query: string): Promise<MentionCandidate[]> {
  const res = await queryClient.fetchQuery({
    queryKey: ['mention-candidates', props.cardId, query] as const,
    queryFn: () =>
      api.get<MentionCandidatesResponse>(
        `/api/mm/cards/${props.cardId}/mention-candidates?q=${encodeURIComponent(query)}`,
        { skipAuthRedirect: true },
      ),
    staleTime: 1_000,
    retry: false,
  });
  return res.users;
}
// Declared before draftSync: its seed watcher is immediate, so the callbacks
// below can run during setup.
const discardKey = discardKeyFor({ id: props.cardId, card_id: props.cardId });

// Mirror typed text to server draft endpoint (500ms debounce). On mount it
// also loads any existing server-side draft into the editor when local is
// empty - covers the cross-device "type at home, finish at work" flow.
const draftSync = useServerDraftSync(
  props.cardId,
  draft.text,
  (loaded) => {
    // Reopening the card inside the discard-undo window would otherwise seed the
    // concept that is on its way out, and the timer would then delete it (plus
    // its attachments) from under the user.
    if (isDraftDiscarding(discardKey)) return;
    draft.setText(loaded);
    if (loaded.trim()) state.value = 'typing';
  },
  doneRefs,
  (loadedFiles) => {
    if (isDraftDiscarding(discardKey)) return;
    seedDone(loadedFiles);
  },
);

const isSending = computed(() => state.value === 'sending');
const canSend = computed(
  () =>
    state.value === 'typing' &&
    draft.text.value.trim().length > 0 &&
    files.value.every((f) => f.status === 'done') &&
    !props.disabled,
);

// One idempotency key per logical reply, reused when the user retries the same
// content after a failure; changing the text or the attachments starts a new
// logical message. Keyed per card, so it survives a modal close/reopen.
const attemptId = `card:${props.cardId}`;
watch(doneRefs, () => clearAttemptKey(attemptId));

const canDiscard = computed(() => !!draft.text.value.trim() || files.value.length > 0);

// Putting content back into the draft during the undo window is an implicit
// undo: the row still exists, and letting the timer fire would delete what was
// just written. A watcher rather than a call in handleTextChange, because the
// draft is also written by attachments, by the queued-post edit flow and by the
// cross-device seed - each of which would otherwise lose its content silently.
// Content-only, so the discard's own clear() does not cancel itself.
watch([() => draft.text.value, doneRefs], ([text, refs]) => {
  if (text.trim() || refs.length > 0) cancelDelayedDiscard(discardKey);
});

function handleTextChange(next: string): void {
  clearAttemptKey(attemptId);
  draft.setText(next);
  if (state.value !== 'sent') {
    state.value = next.trim() ? 'typing' : 'idle';
  }
}

function handleSend(): void {
  if (sendingGuard || createScheduled.isPending.value) return;
  if (state.value !== 'typing') return;
  if (!draft.text.value.trim()) return;
  if (files.value.some((f) => f.status !== 'done')) return;

  sendingGuard = true;
  state.value = 'sending';
  errorMsg.value = null;

  const attachments = files.value
    .filter((f) => f.status === 'done' && !!f.ref)
    .map((f) => ({ name: f.name, mime: f.mime, ref: f.ref as string }));
  const snapshotText = draft.text.value;
  const attemptKey = attemptKeyFor(attemptId);

  scheduleDelayedSend({
    key: props.cardId,
    message: 'Bericht verzonden',
    fire: async () => {
      await mutateAsync({
        cardId: props.cardId,
        message: snapshotText,
        fileRefs: attachments.map((a) => a.ref),
        idempotencyKey: attemptKey,
      });
      clearAttemptKey(attemptId);
      lastSent.value = { message: snapshotText, attachments, at: Date.now() };
      state.value = 'sent';
      // The reply consumed the draft; stop the draft sync before clearing so the
      // debounced PUT cannot resurrect the row we are about to delete.
      draftSync.markConsumed();
      draft.clear();
      deleteDraft.mutate(props.cardId);
      sendingGuard = false;
    },
    onCancel: () => {
      sendingGuard = false;
      state.value = 'typing';
    },
    onError: (err) => {
      sendingGuard = false;
      state.value = 'typing';
      errorMsg.value = (err as Error).message || 'Verzenden mislukt';
    },
  });
}

function handleNewReply(): void {
  cancelDelayedSend(props.cardId);
  sendingGuard = false;
  lastSent.value = null;
  draft.setText('');
  files.value.forEach((f) => removeFile(f.localId));
  state.value = 'idle';
}

function handleSchedule(args: {
  iso: string;
  abortOnThreadChange: boolean;
  markCardDoneOnSend: boolean;
}): void {
  if (sendingGuard || createScheduled.isPending.value) return;
  if (!draft.text.value.trim()) return;
  createScheduled.mutate(
    {
      cardId: props.cardId,
      content: draft.text.value,
      scheduledAt: args.iso,
      abortOnThreadChange: args.abortOnThreadChange,
      markCardDoneOnSend: args.markCardDoneOnSend,
      fileRefs: [...doneRefs.value],
      idempotencyKey: attemptKeyFor(attemptId),
    },
    {
      onSuccess: () => {
        // Clear composer; the strip above will show the new entry. The refs are now
        // owned by the scheduled row, so drop the chips WITHOUT deleting them (clear,
        // not removeFile) and drop the server draft so they do not rehydrate on reload.
        cancelDelayedSend(props.cardId);
        sendingGuard = false;
        clearAttemptKey(attemptId);
        // Stop the draft sync before clearing so the debounced PUT cannot
        // resurrect the row we are about to delete.
        draftSync.markConsumed();
        draft.setText('');
        clear();
        deleteDraft.mutate(props.cardId);
        state.value = 'idle';
        errorMsg.value = null;
      },
      onError: (err) => {
        errorMsg.value = (err as Error).message || 'Inplannen mislukt';
      },
    },
  );
}

function handleDiscard(): void {
  if (isSending.value || createScheduled.isPending.value) return;
  // Snapshot before clearing: undo has to put back text AND the parked
  // attachments, or the next PUT detaches (and reaps) their files.
  const snapshotText = draft.text.value;
  const snapshotFiles = files.value
    .filter((f) => f.status === 'done' && !!f.ref)
    .map((f) => ({ ref: f.ref as string, name: f.name, mime: f.mime, size: f.size }));
  // Stop the draft sync before clearing, so the debounced PUT cannot write an
  // empty body onto the row we are about to delete.
  draftSync.markConsumed();
  draft.clear();
  clear();
  state.value = 'idle';
  errorMsg.value = null;
  function restore(): void {
    draft.setText(snapshotText);
    if (snapshotFiles.length > 0) seedDone(snapshotFiles);
    state.value = snapshotText.trim() || snapshotFiles.length > 0 ? 'typing' : 'idle';
  }
  scheduleDelayedDiscard({
    key: discardKey,
    fire: () => deleteDraft.mutateAsync(props.cardId),
    onUndo: restore,
    onError: () => {
      // The DELETE lands 10s after the click, by which time this composer is
      // often unmounted (card modal closed), so the message goes on the toast
      // bus rather than into a local ref nothing renders any more.
      restore();
      toastBus.add({
        message: 'Weggooien mislukt. Je concept staat er nog.',
        variant: 'error',
        durationMs: 8000,
      });
    },
  });
}

/**
 * Edit a queued post: cancel the schedule first, then drop its content
 * back into the composer. Cancel-first means a 410 (tick-loop already
 * claimed the post in the <60s lock-window) leaves the composer state
 * untouched - the user sees a clear "too late" message instead of a
 * mystery "your text was replaced".
 */
function handleEdit(post: ScheduledPost): void {
  if (draft.text.value.trim() && draft.text.value !== post.content) {
    const ok = window.confirm(
      'Je composer bevat al tekst die nog niet verstuurd is. Bewerken vervangt deze door de inhoud van het geplande bericht. Doorgaan?',
    );
    if (!ok) return;
  }
  cancelScheduled.mutate(post.id, {
    onSuccess: () => {
      draft.setText(post.content);
      // Restore the post's attachments as chips. cancel_scheduled keeps the files,
      // so the refs still point at bytes on disk; seedDone dedupes on ref.
      seedDone(post.files);
      state.value = post.content.trim() || post.files.length > 0 ? 'typing' : 'idle';
      errorMsg.value = null;
    },
    onError: (err) => {
      const msg = (err as Error).message || '';
      if (msg.includes('410') || msg.toLowerCase().includes('sent')) {
        errorMsg.value = 'Te laat. Dit bericht wordt nu verzonden, bewerken kan niet meer.';
      } else {
        errorMsg.value = `Bewerken mislukt: ${msg || 'onbekende fout'}`;
      }
    },
  });
}

function addFilesUpToCap(incoming: File[]): void {
  composer.addFilesUpToCap(incoming, (m) => (errorMsg.value = m));
}

function handleFilePick(): void {
  fileInputRef.value?.click();
}

// Removing or retrying a chip deletes the focused button; return focus to the
// editor so a keyboard user is not dumped on <body>.
function onRemoveFile(localId: string): void {
  removeFile(localId);
  editorRef.value?.focus();
}

function onRetryFile(localId: string): void {
  retry(localId);
  editorRef.value?.focus();
}

function onPickedFiles(e: Event): void {
  const input = e.target as HTMLInputElement;
  addFilesUpToCap(Array.from(input.files ?? []));
  input.value = '';
}

function onPaste(e: ClipboardEvent): void {
  const items = Array.from(e.clipboardData?.items ?? []);
  const pasted: File[] = [];
  for (const item of items) {
    if (item.kind === 'file') {
      const f = item.getAsFile();
      if (f) {
        if (!f.name || f.name === 'image.png' || f.name === 'unknown') {
          const ts = new Date()
            .toISOString()
            .slice(0, 19)
            .replace('T', ' ')
            .replace(/:/g, '-');
          pasted.push(new File([f], `Screenshot ${ts}.png`, { type: f.type || 'image/png' }));
        } else {
          pasted.push(f);
        }
      }
    }
  }
  if (pasted.length > 0) {
    e.preventDefault();
    addFilesUpToCap(pasted);
  }
}

// Drag-and-drop via the shared composable (one implementation for both
// composers). Destructured so `isDraggingFile` unwraps in the template.
const { isDraggingFile, events: dropzoneEvents } = useFileDropzone(addFilesUpToCap);

function handleWrapperClick(e: MouseEvent): void {
  // Leave clicks on buttons, the link-bar field, or the toolbar alone -- they
  // manage their own focus and must not be hijacked back into the editor.
  if ((e.target as HTMLElement).closest('button, input, [role="toolbar"]')) return;
  // Focus the contenteditable so a click somewhere in the composer padding
  // also puts the cursor in the editor (like in notes).
  const pm = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[contenteditable="true"]');
  if (pm && document.activeElement !== pm) pm.focus();
}
</script>

<template>
  <!-- Sent confirmation view -->
  <div
    v-if="state === 'sent' && lastSent"
    :class="[$style.wrapper, 'field-box']"
    data-state="sent"
  >
    <div
      :class="$style.preview"
      data-testid="reply-preview"
      v-html="renderSafeMarkdown(lastSent.message)"
    />
    <div
      v-if="lastSent.attachments.length > 0"
      :class="$style.attachments"
    >
      <span
        v-for="a in lastSent.attachments"
        :key="a.ref"
        :class="$style.chip"
      >
        {{ a.name }}
      </span>
    </div>
    <div :class="$style.footer">
      <button
        type="button"
        :class="$style.newReplyBtn"
        @click="handleNewReply"
      >
        Zojuist verzonden, start een nieuw antwoord
      </button>
    </div>
  </div>

  <!-- Composer view -->
  <div
    v-else
    :class="[$style.wrapper, 'field-box']"
    :data-state="state"
    v-on="dropzoneEvents"
    @click="handleWrapperClick"
    @paste="onPaste"
  >
    <AttachmentDropOverlay v-if="isDraggingFile" />
    <ScheduledStrip
      :card-id="cardId"
      @edit="handleEdit"
    />
    <MessageEditor
      ref="editorRef"
      :value="draft.text.value"
      :disabled="isSending || disabled"
      :tasks="true"
      :account-id="accountId"
      :mention-fetch="fetchMentionCandidates"
      placeholder="Reageer op dit bericht..."
      @change="handleTextChange"
      @submit="handleSend"
      @attach="handleFilePick"
    >
      <template #between>
        <AttachmentChipList
          :files="files"
          @remove="onRemoveFile"
          @retry="onRetryFile"
        />
        <!-- Live regions stay in the DOM (empty -> 0 height) so a screen reader is
             already observing them before the text appears; toggling text on a
             freshly-inserted node is not reliably announced. -->
        <div
          :class="$style.attachmentStatus"
          :data-tone="erroredFiles.length > 0 ? 'error' : 'info'"
          role="status"
          aria-live="polite"
        >
          {{ attachmentStatus }}
        </div>
        <div
          :class="$style.error"
          role="alert"
        >
          {{ errorMsg }}
        </div>
      </template>
      <template #actions>
        <SavedIndicator :error="draftSync.error.value" />
        <DiscardButton
          :disabled="!canDiscard || isSending || createScheduled.isPending.value"
          @discard="handleDiscard"
        />
        <Hint
          :active="!!hintActive"
          :text="hintText ?? ''"
          :supporting-text="hintSupportingText"
          placement="auto"
          @close="emit('hintClose', $event)"
        >
          <SendButton
            :on-send="handleSend"
            :on-schedule="handleSchedule"
            :disabled="!canSend || isSending || createScheduled.isPending.value"
            :is-sending="isSending"
            :card-completion-style="cardTrack === 'reading_list' ? 'gelezen' : 'voltooid'"
            :schedule-disabled-reason="
              !draft.text.value.trim()
                ? 'Schrijf eerst een bericht'
                : erroredFiles.length > 0
                  ? 'Een bijlage is mislukt. Verwijder de bijlage of probeer opnieuw.'
                  : uploadingCount > 0
                    ? 'Wacht tot de bijlagen klaar zijn met uploaden'
                    : undefined
            "
          />
        </Hint>
      </template>
    </MessageEditor>
    <input
      ref="fileInputRef"
      type="file"
      multiple
      hidden
      @change="onPickedFiles"
    >
  </div>
</template>

<style module>
.wrapper {
  /* Border, radius, background and the focus-within glow come from the shared
     `.field-box` (styles/base.css); this keeps only the layout + drop-target. */
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
  /* Equal inset on all sides (top = left = right); the text inset is finished
     off by .md-prose's own small padding. */
  padding: var(--primitives-space-4);
  min-height: 96px;
}

.wrapper[data-state='sending'] :global(.ProseMirror) {
  opacity: 0.5;
  pointer-events: none;
}

.attachments {
  display: flex;
  flex-wrap: wrap;
  gap: var(--primitives-space-4);
  padding: 0 var(--primitives-space-8);
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: var(--primitives-space-4);
  padding: 0.125rem var(--primitives-space-8);
  border-radius: 999px;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  font-size: 0.85rem;
}

.attachmentStatus {
  padding: 0 var(--primitives-space-8);
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
}
.attachmentStatus[data-tone='error'] {
  color: var(--semantics-content-critical-color);
}

.error {
  color: var(--semantics-content-critical-color);
  font-size: 0.85rem;
  padding: 0 var(--primitives-space-8);
}

.footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  /* Query container for the toolbar's responsive overflow (FormatToolbar). */
  container: composer / inline-size;
  padding-top: var(--primitives-space-4);
  /* Verzend's right edge sits ~12px from the box (wrapper padding + this), to
     match the visible left inset of the "Paragraaf" label. */
  padding-right: var(--primitives-space-8);
  gap: var(--primitives-space-8);
}

.wrapper[data-state='sent'] {
  min-height: 0;
}

.wrapper[data-state='sent'] .footer {
  justify-content: flex-end;
}

.attachBtn,
.sendBtn,
.newReplyBtn {
  display: inline-flex;
  align-items: center;
  gap: var(--primitives-space-4);
  padding: 0.25rem 0.75rem;
  border: 1px solid transparent;
  border-radius: var(--primitives-corner-radius-xs);
  background: transparent;
  font-size: 0.9rem;
  color: var(--semantics-content-secondary-color);
}

.attachBtn:hover:not(:disabled),
.newReplyBtn:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
}

.sendBtn {
  background: var(--semantics-links-color);
  color: var(--color-primary-fg);
  border-color: var(--semantics-links-color);
}

.sendBtn:hover:not(:disabled) {
  background: var(--semantics-links-is-hovered-color);
}

.sendBtn:disabled,
.attachBtn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.preview {
  padding: 0.5rem 0.75rem;
  font: var(--primitives-font-body-md-regular-snug);
  color: var(--semantics-content-color);
  word-wrap: break-word;
}

.preview :global(p) { margin: 0 0 var(--primitives-space-8) 0; }
.preview :global(p:last-child) { margin-bottom: 0; }
.preview :global(strong) { font-weight: var(--primitives-font-weight-body-bold); }
.preview :global(em) { font-style: italic; }
/* Calm heading scale (matches the composer editor): H1 modest, H5/H6 not below
   body size. */
.preview :global(h1), .preview :global(h2), .preview :global(h3),
.preview :global(h4), .preview :global(h5), .preview :global(h6) {
  font-weight: var(--primitives-font-weight-body-bold);
  line-height: 1.25;
  margin: 0.5rem 0 0.25rem;
}
.preview :global(h1) { font-size: 1.5rem; }
.preview :global(h2) { font-size: 1.3rem; }
.preview :global(h3) { font-size: 1.15rem; }
.preview :global(h4) { font-size: 1.05rem; }
.preview :global(h5) { font-size: 1rem; }
.preview :global(h6) { font-size: 1rem; color: var(--semantics-content-secondary-color); }
.preview :global(s) { text-decoration: line-through; }
.preview :global(code) {
  font-family: var(--font-mono);
  font-size: 0.9em;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 1px 4px;
  border-radius: var(--primitives-corner-radius-xs);
}
.preview :global(pre) {
  font-family: var(--font-mono);
  padding: var(--primitives-space-8);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-radius: var(--primitives-corner-radius-xs);
  overflow-x: auto;
  margin: 0 0 var(--primitives-space-8) 0;
}
.preview :global(a) {
  color: var(--semantics-links-color);
  text-decoration: underline;
}
.preview :global(ul), .preview :global(ol) {
  margin: 0 0 var(--primitives-space-8) 0;
  padding-left: var(--primitives-space-20);
}
.preview :global(blockquote) {
  border-left: 3px solid var(--semantics-dividers-color);
  padding-left: var(--primitives-space-12);
  margin: 0 0 var(--primitives-space-8) 0;
  color: var(--semantics-content-secondary-color);
}
.preview :global(li:has(> input[type="checkbox"])) {
  list-style: none;
  margin-left: calc(-1 * var(--primitives-space-16));
}
.preview :global(input[type="checkbox"]) {
  margin-right: var(--primitives-space-4);
  accent-color: var(--semantics-links-color);
}
</style>
