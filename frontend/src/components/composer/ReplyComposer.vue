<!--
  Reply composer - Markdown editor + file uploads + draft sync + scheduled send.
  Orchestrates MarkdownEditor, SendButton, SavedIndicator, ScheduledStrip.
-->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';

import { useCancelCleanup, useCreateReply, usePatchCard } from '../../api/hooks';
import { useCancelScheduled, useCreateScheduled, useDeleteDraft } from '../../api/outgoingPosts';
import { api } from '../../api/client';
import type {
  Card,
  CardContent,
  ChannelCandidate,
  ChannelSource,
  MentionCandidate,
  MentionCandidatesResponse,
  MentionSource,
  OutgoingDestination,
} from '../../types/api';
import { channelTargetFromContent, type ChannelTarget } from '../../lib/channelLabel';
import { scheduleCleanupToast } from '../../lib/cleanupToast';
import {
  cancelDelayedDiscard,
  discardKeyFor,
  scheduleDelayedDiscard,
} from '../../lib/delayedDiscard';
import { cancelDelayedSend, scheduleDelayedSend } from '../../lib/delayedSend';
import { attemptKeyFor, clearAttemptKey, isDraftDiscarding } from '../../lib/pendingDrafts';
import { renderSafeMarkdown } from '../../lib/markdown';
import { useFileDropzone } from '../../composables/useFileDropzone';
import { useMessageComposer } from '../../composables/useMessageComposer';
import { useReplyDraft } from '../../composables/useReplyDraft';
import { useServerDraftSync } from '../../composables/useServerDraftSync';
import type { ScheduledPost } from '../../types/api';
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
  /** Only used to label the channel option; null disables it, with a reason. */
  card?: Card | null;
  /** That card's live content: the channel kind and display name live there,
   *  not on the card. Absent while it loads, or when the post is gone. */
  cardContent?: CardContent | null;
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
const sendButtonRef = ref<{ openSchedule: () => void } | null>(null);

// Reset per compose: posting to a channel by accident is louder than posting to
// a thread by accident.
const destination = ref<OutgoingDestination>('thread');

// Same lifetime as `destination`: both ride along on either send path, so both
// live here rather than inside the panel that only draws them.
const markDoneOnSend = ref(false);

// Gated on channel_id, not on the slug: the id is what the backend posts to
// (409 without one), and the slug is only ever a label. A card can have one
// without the other.
const channelTarget = computed<ChannelTarget | null>(() => {
  if (props.card?.source !== 'mattermost') return null;
  const sd = props.card.source_data;
  if (!sd.channel_id) return null;
  return (
    channelTargetFromContent(props.cardContent, sd.channel_name) ?? { kind: 'channel', name: '' }
  );
});

const { mutateAsync } = useCreateReply();
const patchCard = usePatchCard();
const cancelCleanup = useCancelCleanup();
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
      api.post<MentionCandidatesResponse>(
        `/api/mm/cards/${props.cardId}/mention-candidates`,
        { q: query },
        { skipAuthRedirect: true },
      ),
    staleTime: 1_000,
    retry: false,
  });
  return res.users;
}

// Mentions are scoped to the card's own channel.
const mentions = computed<MentionSource>(() => ({
  fetch: fetchMentionCandidates,
  accountId: props.accountId ?? null,
}));

async function fetchChannelCandidates(query: string): Promise<ChannelCandidate[]> {
  const res = await queryClient.fetchQuery({
    queryKey: ['channel-candidates', props.cardId, query] as const,
    queryFn: () =>
      api.post<MentionCandidatesResponse>(
        `/api/mm/cards/${props.cardId}/mention-candidates`,
        { q: query, kind: 'channel' },
        { skipAuthRedirect: true },
      ),
    staleTime: 1_000,
    retry: false,
  });
  return res.channels;
}

const channels = computed<ChannelSource>(() => ({ fetch: fetchChannelCandidates }));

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

// Set by the send and schedule paths, which delete the row themselves. Without
// it their draft.clear() would read as "the user emptied this" below.
let draftConsumed = false;

// This composer has no discard button; emptying it is the discard. Both
// directions run through one watcher, because the draft is written by typing,
// by attachments and by the queued-post edit flow alike:
//
// - content -> the concept lives. This also takes back a discard started from
//   the Concepten list, which would otherwise delete what was just written.
// - empty -> clean the concept up after the same 10s window, silently: the user
//   is mid-edit and did not ask for a message. Typing again is the undo.
watch([() => draft.text.value, doneRefs], ([text, refs]) => {
  if (text.trim() || refs.length > 0) {
    draftConsumed = false;
    cancelDelayedDiscard(discardKey);
    return;
  }
  if (draftConsumed) return;
  // Nothing was ever stored for this card, so there is nothing to clean up.
  if (!draftSync.savedAt.value) return;
  // Stop the debounced PUT before it writes an empty body onto the row we are
  // about to delete.
  draftSync.markConsumed();
  scheduleDelayedDiscard({
    key: discardKey,
    silent: true,
    fire: () => deleteDraft.mutateAsync(props.cardId),
  });
});

function handleTextChange(next: string): void {
  clearAttemptKey(attemptId);
  draft.setText(next);
  if (state.value !== 'sent') {
    state.value = next.trim() ? 'typing' : 'idle';
  }
}

// The same two calls CardActions' Voltooi/Gelezen button makes, so the undo
// window and the Mattermost unsave behind it behave identically. The card is
// read now rather than snapshotted at send time: it may have been completed
// by hand during the undo window, and a second cleanup would retract a saved
// flag the user did not ask to lose.
function completeCardAfterSend(): void {
  const card = props.card;
  if (!card || card.completed_at !== null) return;
  patchCard.mutate({ id: card.id, completed_at: new Date().toISOString() });
  scheduleCleanupToast({
    card,
    message: card.track === 'reading_list' ? 'Gelezen' : 'Voltooid',
    cancel: (id) => cancelCleanup.mutateAsync(id),
  });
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
  // Snapshotted here, not read at fire time: scheduleDelayedSend's undo window
  // means the actual send happens later, and by then a reset or a new choice
  // must not be able to change where an already-committed message goes.
  const snapshotDestination = destination.value;
  const snapshotMarkDone = markDoneOnSend.value;

  scheduleDelayedSend({
    key: props.cardId,
    message: 'Bericht verzonden',
    fire: async () => {
      await mutateAsync({
        cardId: props.cardId,
        message: snapshotText,
        fileRefs: attachments.map((a) => a.ref),
        idempotencyKey: attemptKey,
        destination: snapshotDestination,
      });
      clearAttemptKey(attemptId);
      lastSent.value = { message: snapshotText, attachments, at: Date.now() };
      state.value = 'sent';
      // The reply consumed the draft; stop the draft sync before clearing so the
      // debounced PUT cannot resurrect the row we are about to delete.
      draftConsumed = true;
      draftSync.markConsumed();
      draft.clear();
      destination.value = 'thread';
      // Inside fire and after the await: an undone send never reaches here, and
      // a failed one throws before it, so neither completes the card.
      if (snapshotMarkDone) completeCardAfterSend();
      markDoneOnSend.value = false;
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
      destination: destination.value,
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
        draftConsumed = true;
        draftSync.markConsumed();
        draft.setText('');
        clear();
        destination.value = 'thread';
        markDoneOnSend.value = false;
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
      // Continue the queued post's own choice, not the per-compose default -
      // unless the channel radio is now disabled (card lost its channel).
      destination.value = channelTarget.value ? post.destination : 'thread';
      markDoneOnSend.value = post.mark_card_done_on_send;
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

// 'r' (see CardDetailsModal): put the cursor in the reply field. Delegates to
// MessageEditor's own focus(), the same one the chip-removal fallback above uses.
// `destination` is exposed too, so the modal's section header can follow it
// without a second copy of this state.
defineExpose({ focus: () => editorRef.value?.focus(), destination });

// Ctrl/Cmd+Shift+Enter (MessageEditor's `schedule` emit): open the same
// popover the chevron does. Not gated by shortcutsEnabled - it's a modifier
// combo, not a letter shortcut - and works while typing, unlike the letters
// CardDetailsModal owns.
function openScheduleFromShortcut(): void {
  sendButtonRef.value?.openSchedule();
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
    :class="$style.wrapper"
    :data-state="state"
    v-on="dropzoneEvents"
    @paste="onPaste"
  >
    <MessageEditor
      ref="editorRef"
      :value="draft.text.value"
      :disabled="isSending || disabled"
      :mentions="mentions"
      :channels="channels"
      accessible-label="Antwoord"
      placeholder="Reageer op dit bericht..."
      @change="handleTextChange"
      @submit="handleSend"
      :on-attach="handleFilePick"
      @schedule="openScheduleFromShortcut"
    >
      <template #above>
        <AttachmentDropOverlay v-if="isDraggingFile" />
        <ScheduledStrip
          :card-id="cardId"
          @edit="handleEdit"
        />
      </template>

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
        <Hint
          :active="!!hintActive"
          :text="hintText ?? ''"
          :supporting-text="hintSupportingText"
          placement="auto"
          @close="emit('hintClose', $event)"
        >
          <SendButton
            ref="sendButtonRef"
            :on-send="handleSend"
            :on-schedule="handleSchedule"
            :disabled="!canSend || isSending || createScheduled.isPending.value"
            :is-sending="isSending"
            :card-completion-style="cardTrack === 'reading_list' ? 'gelezen' : 'voltooid'"
            :destination="destination"
            :channel-target="channelTarget"
            :mark-done-on-send="markDoneOnSend"
            @update:destination="destination = $event"
            @update:mark-done-on-send="markDoneOnSend = $event"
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
/* Behaviour only: the drop target and the paste/state hooks. The frame is
   MessageEditor's, so it cannot drift from the other composers. */
.wrapper {
  position: relative;
  display: flex;
  flex-direction: column;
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
