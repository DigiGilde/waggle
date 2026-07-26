<!--
  Reply composer - Markdown editor + file uploads + draft sync + scheduled send.
  Orchestrates MarkdownEditor, SendButton, SavedIndicator, ScheduledStripModal.
-->
<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import type { Editor } from '@tiptap/core';
import { useQueryClient } from '@tanstack/vue-query';

import { useCreateReply } from '../../api/hooks';
import { useCancelScheduled, useCreateScheduled, useDeleteDraft } from '../../api/outgoingPosts';
import { api } from '../../api/client';
import type { MentionCandidate, MentionCandidatesResponse } from '../../types/api';
import { MentionSuggest } from './extensions/mentionSuggest';
import { cancelDelayedSend, scheduleDelayedSend } from '../../lib/delayedSend';
import { renderSafeMarkdown } from '../../lib/markdown';
import { useFileUpload } from '../../composables/useFileUpload';
import { useReplyDraft } from '../../composables/useReplyDraft';
import { useServerDraftSync } from '../../composables/useServerDraftSync';
import type { ScheduledPost } from '../../types/api';
import MarkdownEditor from './MarkdownEditor.vue';
import FormatToolbar from './FormatToolbar.vue';
import LinkBar from './LinkBar.vue';
import EmojiPicker from './EmojiPicker.vue';
import SavedIndicator from './SavedIndicator.vue';
import SendButton from './SendButton.vue';
import Hint from '../hints/Hint.vue';
import ScheduledStripModal from '../scheduling/ScheduledStripModal.vue';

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
const { files, addFile, seedDone, removeFile, retry, clear } = useFileUpload();

// The refs of files that finished parking - the only ones that can travel with a
// send or a schedule. Feeds the draft sync so a bijlage survives a reload.
const doneRefs = computed(() =>
  files.value.flatMap((f) => (f.status === 'done' && f.ref ? [f.ref] : [])),
);

const uploadingCount = computed(
  () => files.value.filter((f) => f.status === 'pending' || f.status === 'uploading').length,
);
const erroredFiles = computed(() => files.value.filter((f) => f.status === 'error'));

// Sent to an aria-live region so a screen-reader (and any keyboard) user hears why
// Verzend is disabled, instead of hitting a silently dead button.
const attachmentStatus = computed(() => {
  if (erroredFiles.value.length > 0) {
    const detail = erroredFiles.value
      .map((f) => (f.error ? `${f.name} (${f.error})` : f.name))
      .join(', ');
    return `Uploaden mislukt: ${detail}. Verwijder de bijlage of probeer opnieuw.`;
  }
  if (uploadingCount.value > 0) {
    return uploadingCount.value === 1
      ? 'Een bijlage wordt geüpload...'
      : `${uploadingCount.value} bijlagen worden geüpload...`;
  }
  return '';
});

const state = ref<State>(draft.text.value ? 'typing' : 'idle');
const lastSent = ref<SentSnapshot | null>(null);
const errorMsg = ref<string | null>(null);
let sendingGuard = false;
const fileInputRef = ref<HTMLInputElement | null>(null);

// shallowRef: keep the Tiptap editor out of Vue's deep reactivity (proxying it
// breaks ProseMirror transactions). Captured once the editor is ready.
const editor = shallowRef<Editor | null>(null);
const linkBarOpen = ref(false);
const emojiPickerOpen = ref(false);
function handleEditorReady(e: Editor): void {
  editor.value = e;
}
function openLinkBar(): void {
  if (state.value === 'sending' || props.disabled) return;
  linkBarOpen.value = true;
}
function openEmojiPicker(): void {
  if (state.value === 'sending' || props.disabled) return;
  emojiPickerOpen.value = !emojiPickerOpen.value;
}
function insertEmoji(emoji: { name: string; unicode: string }): void {
  editor.value?.chain().focus().insertContent(emoji.unicode).run();
  emojiPickerOpen.value = false;
}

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
const mentionExtensions = [
  MentionSuggest.configure({
    fetch: fetchMentionCandidates,
    accountId: props.accountId ?? null,
  }),
];

// Mirror typed text to server draft endpoint (500ms debounce). On mount it
// also loads any existing server-side draft into the editor when local is
// empty - covers the cross-device "type at home, finish at work" flow.
const draftSync = useServerDraftSync(
  props.cardId,
  draft.text,
  (loaded) => {
    draft.setText(loaded);
    if (loaded.trim()) state.value = 'typing';
  },
  doneRefs,
  seedDone,
);

const isSending = computed(() => state.value === 'sending');
const canSend = computed(
  () =>
    state.value === 'typing' &&
    draft.text.value.trim().length > 0 &&
    files.value.every((f) => f.status === 'done') &&
    !props.disabled,
);

function handleTextChange(next: string): void {
  draft.setText(next);
  if (state.value !== 'sent') {
    state.value = next.trim() ? 'typing' : 'idle';
  }
}

function handleSend(): void {
  if (sendingGuard) return;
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

  scheduleDelayedSend({
    key: props.cardId,
    message: 'Bericht verzonden',
    fire: async () => {
      await mutateAsync({
        cardId: props.cardId,
        message: snapshotText,
        fileRefs: attachments.map((a) => a.ref),
      });
      lastSent.value = { message: snapshotText, attachments, at: Date.now() };
      state.value = 'sent';
      draft.clear();
      // The reply consumed the draft; drop the server copy too, else its content and
      // now-sent refs linger (and reload later via the draft sync).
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
  if (!draft.text.value.trim()) return;
  // Random UUID (36 chars) - server's idempotency_key field caps at 64 so
  // we cannot stuff cardId+iso+timestamp in there without overflowing.
  // crypto.randomUUID() requires a secure context (https or localhost);
  // when accessed over plain-http on a non-localhost hostname it is
  // undefined, so fall back to a Math.random()-built id.
  const idempotencyKey =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `key-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  createScheduled.mutate(
    {
      cardId: props.cardId,
      content: draft.text.value,
      scheduledAt: args.iso,
      abortOnThreadChange: args.abortOnThreadChange,
      markCardDoneOnSend: args.markCardDoneOnSend,
      fileRefs: [...doneRefs.value],
      idempotencyKey,
    },
    {
      onSuccess: () => {
        // Clear composer; the strip above will show the new entry. The refs are now
        // owned by the scheduled row, so drop the chips WITHOUT deleting them (clear,
        // not removeFile) and drop the server draft so they do not rehydrate on reload.
        cancelDelayedSend(props.cardId);
        sendingGuard = false;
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

function onKeyDown(e: KeyboardEvent): void {
  // Ctrl/Cmd+K opens the link-bar regardless of compose-state (works on an
  // empty composer too, to insert a fresh link).
  if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    openLinkBar();
    return;
  }
  if (state.value !== 'typing') return;
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    handleSend();
  }
}

// Mattermost + Waggle cap: max 5 files per post.
const MAX_FILES = 5;

function addFilesUpToCap(incoming: File[]): void {
  const slots = MAX_FILES - files.value.length;
  if (slots <= 0) {
    errorMsg.value = `Maximaal ${MAX_FILES} bijlagen per bericht.`;
    return;
  }
  if (incoming.length > slots) {
    errorMsg.value = `Maximaal ${MAX_FILES} bijlagen per bericht. Extra bestanden niet toegevoegd.`;
  }
  incoming.slice(0, slots).forEach(addFile);
}

function handleFilePick(): void {
  fileInputRef.value?.click();
}

// Removing or retrying a chip deletes the focused button; return focus to the
// editor so a keyboard user is not dumped on <body>.
function onRemoveFile(localId: string): void {
  removeFile(localId);
  editor.value?.chain().focus().run();
}

function onRetryFile(localId: string): void {
  retry(localId);
  editor.value?.chain().focus().run();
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

// Dragover feedback. dragenter/leave fire per child element, so count depth
// rather than toggling a bool - otherwise the overlay flickers over the editor.
const isDraggingFile = ref(false);
let dragDepth = 0;

function onDragEnter(e: DragEvent): void {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth += 1;
  isDraggingFile.value = true;
}

function onDragLeave(): void {
  dragDepth -= 1;
  if (dragDepth <= 0) {
    dragDepth = 0;
    isDraggingFile.value = false;
  }
}

function onDrop(e: DragEvent): void {
  e.preventDefault();
  dragDepth = 0;
  isDraggingFile.value = false;
  addFilesUpToCap(Array.from(e.dataTransfer?.files ?? []));
}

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
    :class="$style.wrapper"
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
    @click="handleWrapperClick"
    @paste="onPaste"
    @dragenter.prevent="onDragEnter"
    @dragover.prevent
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div
      v-if="isDraggingFile"
      :class="$style.dropzone"
      aria-hidden="true"
    >
      Sleep hier de bijlagen heen die je wilt meesturen
    </div>
    <ScheduledStripModal
      :card-id="cardId"
      @edit="handleEdit"
    />
    <MarkdownEditor
      :value="draft.text.value"
      :on-change="handleTextChange"
      placeholder="Reageer op dit bericht..."
      :on-key-down="onKeyDown"
      :read-only="isSending || disabled"
      :extra-extensions="mentionExtensions"
      :on-ready="handleEditorReady"
    />
    <LinkBar
      v-if="linkBarOpen"
      :editor="editor"
      @close="linkBarOpen = false"
    />
    <div :class="$style.emojiAnchor">
      <EmojiPicker
        v-if="emojiPickerOpen"
        @select="insertEmoji"
        @close="emojiPickerOpen = false"
      />
    </div>
    <div
      v-if="files.length > 0"
      :class="$style.attachments"
    >
      <span
        v-for="f in files"
        :key="f.localId"
        :class="$style.chip"
        :data-status="f.status"
        :title="f.error"
      >
        <img
          v-if="f.previewUrl"
          :class="$style.chipThumb"
          :src="f.previewUrl"
          alt=""
        >
        <nldd-icon
          v-else
          name="paperclip"
          size="16"
          aria-hidden="true"
        />
        {{ f.name }}
        <span
          v-if="f.status === 'uploading'"
          :class="$style.spinner"
          aria-hidden="true"
        />
        <span
          v-if="f.status === 'error'"
          :class="$style.chipError"
        >
          Mislukt
        </span>
        <button
          v-if="f.status === 'error'"
          type="button"
          :class="$style.retryBtn"
          :aria-label="`Opnieuw uploaden: ${f.name}`"
          @click="onRetryFile(f.localId)"
        >
          Opnieuw
        </button>
        <button
          type="button"
          :class="$style.removeBtn"
          :aria-label="`Verwijder ${f.name}`"
          @click="onRemoveFile(f.localId)"
        >
          &times;
        </button>
      </span>
    </div>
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
    <div :class="$style.footer">
      <input
        ref="fileInputRef"
        type="file"
        multiple
        hidden
        @change="onPickedFiles"
      >
      <div :class="$style.footerLeft">
        <FormatToolbar
          :editor="editor"
          :show-todo="true"
          @open-link="openLinkBar"
          @attach="handleFilePick"
          @open-emoji="openEmojiPicker"
        />
      </div>
      <SavedIndicator :error="draftSync.error.value" />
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
          :disabled="!canSend || isSending"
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
    </div>
  </div>
</template>

<style module>
.wrapper {
  position: relative;
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-sm);
  background: var(--semantics-surfaces-base-background-color);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
  /* Equal inset on all sides (top = left = right); the text inset is finished
     off by .md-prose's own small padding. */
  padding: var(--primitives-space-4);
  min-height: 96px;
  cursor: text;
  transition: border-color var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default), box-shadow var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default);
}

.wrapper:focus-within {
  border-color: var(--semantics-links-color);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--semantics-links-color) 20%, transparent);
}

/* Drag-a-file overlay. pointer-events:none so the drop still reaches the wrapper. */
.dropzone {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--primitives-space-12);
  text-align: center;
  border: 2px dashed var(--semantics-links-color);
  border-radius: var(--primitives-corner-radius-sm);
  background: color-mix(
    in srgb,
    var(--semantics-links-color) 8%,
    var(--semantics-surfaces-base-background-color)
  );
  color: var(--semantics-content-color);
  pointer-events: none;
}

.wrapper[data-state='sending'] :global(.ProseMirror) {
  opacity: 0.5;
  pointer-events: none;
}

.wrapper :global(.ProseMirror) {
  outline: none;
  min-height: 3rem;
}

.wrapper :global(.ProseMirror):focus,
.wrapper :global(.ProseMirror):focus-visible {
  outline: none;
  box-shadow: none;
}

.wrapper :global(.ProseMirror p.is-editor-empty:first-child::before) {
  color: var(--semantics-content-secondary-color);
  content: attr(data-placeholder);
  float: left;
  height: 0;
  pointer-events: none;
}

.wrapper :global(ul[data-type="taskList"]) {
  list-style: none;
  padding-left: 0;
  margin: 0 0 var(--primitives-space-8) 0;
}
.wrapper :global(ul[data-type="taskList"] li) {
  display: flex;
  align-items: flex-start;
  gap: var(--primitives-space-8);
  margin: 0 0 var(--primitives-space-4) 0;
}
.wrapper :global(ul[data-type="taskList"] li > label) {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  margin-top: 3px;
}
.wrapper :global(ul[data-type="taskList"] li > label > input[type="checkbox"]) {
  width: 16px;
  height: 16px;
  accent-color: var(--semantics-links-color);
  cursor: pointer;
}
.wrapper :global(ul[data-type="taskList"] li > div) {
  flex: 1;
  min-width: 0;
}
.wrapper :global(ul[data-type="taskList"] li > div > p) { margin: 0; }
.wrapper :global(ul[data-type="taskList"] li[data-checked="true"] > div) {
  color: var(--semantics-content-secondary-color);
  text-decoration: line-through;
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

.chipThumb {
  width: 1.25rem;
  height: 1.25rem;
  border-radius: 3px;
  object-fit: cover;
  flex: none;
}

.chip[data-status='error'] {
  background: color-mix(in oklab, var(--semantics-content-critical-color) 15%, var(--semantics-buttons-neutral-tinted-background-color));
}

/* Non-color cue for the error state (WCAG 1.4.1): a text label, not only the tint. */
.chipError {
  color: var(--semantics-content-critical-color);
  font-size: var(--primitives-font-size-80);
  font-weight: var(--primitives-font-weight-body-bold);
}

.attachmentStatus {
  padding: 0 var(--primitives-space-8);
  color: var(--semantics-content-secondary-color);
}
.attachmentStatus[data-tone='error'] {
  color: var(--semantics-content-critical-color);
}

.spinner {
  width: 0.75rem;
  height: 0.75rem;
  border: 2px solid var(--semantics-dividers-color);
  border-top-color: var(--semantics-links-color);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.retryBtn,
.removeBtn {
  background: none;
  border: none;
  color: var(--semantics-content-secondary-color);
  cursor: pointer;
  padding: 0 0.125rem;
}

.removeBtn {
  font-size: 1.1rem;
  line-height: 1;
}

.retryBtn {
  text-decoration: underline;
}

.error {
  color: var(--semantics-content-critical-color);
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

.footerLeft {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-4);
  min-width: 0;
  flex-wrap: wrap;
}

/* Anchor so the emoji picker pops up above the toolbar instead of pushing
   the layout. The picker root (EmojiPicker's own absolute element) is the
   direct child div. */
.emojiAnchor {
  position: relative;
}
.emojiAnchor > div {
  position: absolute;
  bottom: calc(100% + var(--primitives-space-4));
  left: 0;
  top: auto;
}

.wrapper[data-state='sent'] {
  min-height: 0;
}

.wrapper[data-state='sent'] .footer {
  justify-content: flex-end;
}

.newReplyBtn {
  display: inline-flex;
  align-items: center;
  gap: var(--primitives-space-4);
  padding: 0.25rem 0.75rem;
  border: 1px solid transparent;
  border-radius: var(--primitives-corner-radius-xs);
  background: transparent;
  cursor: pointer;
  font-size: 0.9rem;
  color: var(--semantics-content-secondary-color);
}

.newReplyBtn:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
}

.preview {
  padding: 0.5rem 0.75rem;
  line-height: var(--primitives-line-height-snug);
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
.preview :global(h1) { font-size: 1.5em; }
.preview :global(h2) { font-size: 1.3em; }
.preview :global(h3) { font-size: 1.15em; }
.preview :global(h4) { font-size: 1.05em; }
.preview :global(h5) { font-size: 1em; }
.preview :global(h6) { font-size: 1em; color: var(--semantics-content-secondary-color); }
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
