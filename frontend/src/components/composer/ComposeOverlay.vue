<!--
  ComposeOverlay - a new Mattermost message to a channel or person, not tied to a
  saved card. A centered Modal (focus-trap + scroll-lock + Escape) mirroring
  ReplyComposer's stack: TargetPicker + editor + attachments + SendButton
  (send-now with an undo window, or schedule). Content/target autosave to the
  single new-message draft so a reload does not lose the message.
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

import { useQueryClient } from '@tanstack/vue-query';

import { ApiError } from '../../api/client';
import { useMattermostAccounts } from '../../api/hooks';
import { fetchChannelCandidates, fetchChannelMentionCandidates } from '../../api/mmCompose';
import {
  cancelDelayedDiscard,
  discardKeyFor,
  scheduleDelayedDiscard,
} from '../../lib/delayedDiscard';
import {
  outgoingQk,
  useCreateNewMessageDraft,
  useCreateNewMessageScheduled,
  useDeleteNewMessageDraft,
  useNewMessageDraftById,
  useSendMessage,
  useUpdateNewMessageDraft,
} from '../../api/outgoingPosts';
import type { PutNewMessageDraftArgs } from '../../api/outgoingPosts';
import { unreadQk } from '../../api/unread';
import { useFileDropzone } from '../../composables/useFileDropzone';
import { useMessageComposer } from '../../composables/useMessageComposer';
import { scheduleDelayedSend } from '../../lib/delayedSend';
import { takePastedFiles } from '../../lib/pastedFiles';
import {
  adoptAttemptKey,
  attemptKeyFor,
  clearAttemptKey,
  lockPendingDraft,
  newIdempotencyKey,
  unlockPendingDraft,
} from '../../lib/pendingDrafts';
import { useComposer } from '../../stores/composer';
import type {
  ChannelCandidate,
  ChannelSource,
  MentionCandidate,
  MentionSource,
  NewMessageDraft,
  Target,
} from '../../types/api';
import { notificationBus } from '../notifications';
import { COMPOSER_WORKSPACE_ROWS } from './composerCommands';
import MessageEditor from './MessageEditor.vue';
import SavedIndicator from './SavedIndicator.vue';
import SendButton from './SendButton.vue';
import TargetPicker from './TargetPicker.vue';
import AttachmentChipList from '../attachments/AttachmentChipList.vue';
import AttachmentDropOverlay from '../attachments/AttachmentDropOverlay.vue';
import Modal from '../Modal.vue';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();

const targetPickerRef = ref<{ focus: () => void } | null>(null);
const editorRef = ref<{ focus: () => void } | null>(null);
const sendButtonRef = ref<{ openSchedule: () => void } | null>(null);

const composer = useComposer();
const qc = useQueryClient();
const { mattermostAccounts } = useMattermostAccounts();
const accountId = ref<string | null>(null);
const target = ref<Target | null>(null);
const content = ref('');
const errorMsg = ref<string | null>(null);
// Last autosave failure, mirrored by ReplyComposer's SavedIndicator: without it
// a dead backend eats every debounced save silently while the file header
// promises "a reload does not lose the message".
const saveError = ref<string | null>(null);
// The new-message concept being edited. null = a fresh message not yet persisted;
// the first autosave creates the concept and adopts its id.
const currentDraftId = ref<string | null>(null);

const { files, seedDone, removeFile, retry, clear, doneRefs, uploadingCount, erroredFiles, attachmentStatus, addFilesUpToCap } =
  useMessageComposer();

// Drag-and-drop via the shared composable (one implementation for both
// composers). Destructured so `isDraggingFile` unwraps in the template (a ref
// read off a plain object does not). resetDropzone() runs on open because
// ComposeOverlay stays mounted between opens, unlike ReplyComposer.
const {
  isDraggingFile,
  events: dropzoneEvents,
  reset: resetDropzone,
} = useFileDropzone((incoming) => addFilesUpToCap(incoming, (m) => (errorMsg.value = m)));

const fileInputRef = ref<HTMLInputElement | null>(null);
function handleFilePick(): void {
  fileInputRef.value?.click();
}

// @-mention candidates scoped to the chosen target channel (a person/DM has no
// channel to mention within). A stable closure so MessageEditor builds the
// extension once; it re-reads the current target on each `@`.
async function mentionFetch(q: string): Promise<MentionCandidate[]> {
  const t = target.value;
  const channelId = t && t.kind !== 'person' ? t.channel_id : null;
  const acct = accountId.value;
  if (!channelId || !acct) return [];
  return qc.fetchQuery({
    queryKey: ['channel-mention-candidates', acct, channelId, q] as const,
    queryFn: () => fetchChannelMentionCandidates(acct, channelId, q),
    staleTime: 1_000,
    retry: false,
  });
}

// Mentions are scoped to the chosen target channel.
const mentions = computed<MentionSource>(() => ({
  fetch: mentionFetch,
  accountId: accountId.value,
}));

// The target only decides which rows are same-team, and so whether a row
// inserts ~slug or a URL; candidates span every team either way.
async function channelFetch(q: string): Promise<ChannelCandidate[]> {
  const t = target.value;
  const channelId = (t && t.kind !== 'person' ? t.channel_id : null) ?? null;
  const acct = accountId.value;
  if (!acct) return [];
  return qc.fetchQuery({
    queryKey: ['channel-candidates', acct, channelId, q] as const,
    queryFn: () => fetchChannelCandidates(acct, channelId, q),
    staleTime: 1_000,
    retry: false,
  });
}

const channels = computed<ChannelSource>(() => ({ fetch: channelFetch }));

// `@` needs a channel to resolve members against. Not the account: the editor
// only renders once one is connected.
const mentionHint = computed(() =>
  target.value && target.value.kind !== 'person' ? null : 'Kies eerst een kanaal bij Aan',
);

const draftByIdQuery = useNewMessageDraftById(currentDraftId);
const createDraft = useCreateNewMessageDraft();
const updateDraft = useUpdateNewMessageDraft();
const deleteDraft = useDeleteNewMessageDraft();
const sendMessage = useSendMessage();
const createScheduled = useCreateNewMessageScheduled();

const chosenAccount = computed(() =>
  mattermostAccounts.value.find((a) => a.id === accountId.value) ?? null,
);

function seedFromDraft(draft: NewMessageDraft): void {
  content.value = draft.content ?? '';
  if (draft.account_id && mattermostAccounts.value.some((a) => a.id === draft.account_id)) {
    accountId.value = draft.account_id;
  }
  if (draft.files?.length) seedDone(draft.files);
  if (draft.channel_id) {
    target.value = {
      kind: draft.channel_type === 'D' || draft.channel_type === 'G' ? 'conversation' : 'channel',
      display_name: draft.channel_display_name ?? 'Kanaal',
      channel_id: draft.channel_id,
      channel_type: draft.channel_type,
      team_id: null,
      team_display_name: draft.team_display_name,
      mm_user_id: null,
      username: null,
      avatar_version: 0,
      last_viewed_at: 0,
      last_post_at: 0,
    };
  } else if (draft.dm_user_id) {
    target.value = {
      kind: 'person',
      display_name: draft.dm_display_name ?? 'Persoon',
      channel_id: null,
      channel_type: null,
      team_id: null,
      team_display_name: null,
      mm_user_id: draft.dm_user_id,
      username: null,
      avatar_version: 0,
      last_viewed_at: 0,
      last_post_at: 0,
    };
  }
}

function pickDefaultAccount(): void {
  const accts = mattermostAccounts.value;
  accountId.value = (accts.find((a) => a.status === 'ok') ?? accts[0])?.id ?? null;
}

/** A person handed over by `openTo`, on the server they were found on. False
 *  when that account is not (or no longer) linked: then "Aan" stays empty. */
function seedRecipient(): boolean {
  const to = composer.recipient.value;
  if (!to || !mattermostAccounts.value.some((a) => a.id === to.accountId)) return false;
  accountId.value = to.accountId;
  target.value = {
    kind: 'person',
    display_name: to.displayName,
    channel_id: null,
    channel_type: null,
    team_id: null,
    team_display_name: null,
    mm_user_id: to.userId,
    username: to.username,
    avatar_version: to.avatarVersion,
    last_viewed_at: 0,
    last_post_at: 0,
  };
  return true;
}

// On open: clear stale state, adopt the requested concept id (null = a fresh
// message), and pick a default account. A reopened concept overrides content,
// target and account once it loads (seedFromDraft). `seeded` gates autosave until
// that has happened - or immediately, for a brand-new blank message.
let seeded = false;
// Bumped whenever the composer switches context (open, close, send-reset);
// timers and mutation callbacks from an older session must not touch the new one.
let session = 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let creating = false;
// True while the change flushing through the autosave watcher came from
// seedFromDraft, not from the user.
let seedEcho = false;
// Set when "Aan" is filled in at open: the cursor then belongs in the message.
let focusEditorOnOpen = false;
watch(
  () => props.open,
  (isOpen) => {
    session += 1;
    seeded = false;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!isOpen) return;
    content.value = '';
    target.value = null;
    clear();
    resetDropzone();
    errorMsg.value = null;
    saveError.value = null;
    currentDraftId.value = composer.draftId.value ?? null;
    pickDefaultAccount();
    focusEditorOnOpen = currentDraftId.value === null && seedRecipient();
    if (currentDraftId.value === null) seeded = true;
    if (!focusEditorOnOpen) nextTick(() => targetPickerRef.value?.focus?.());
  },
  { immediate: true },
);

// Accounts arriving after the overlay opened: pick a default if we have none yet.
watch(mattermostAccounts, (accts) => {
  if (props.open && !accountId.value && accts.length) pickDefaultAccount();
  if (props.open && !target.value && currentDraftId.value === null) seedRecipient();
});

// Seed a reopened concept once its data has loaded.
watch(
  [() => draftByIdQuery.isSuccess.value, () => draftByIdQuery.data.value],
  ([ready, draft]) => {
    if (!props.open || seeded || currentDraftId.value === null || !ready || !draft) return;
    seeded = true;
    seedEcho = true;
    seedFromDraft(draft);
    // If seeding changed nothing the autosave watcher never consumes the echo;
    // drop it after this flush so the first real edit is not swallowed.
    void nextTick(() => {
      seedEcho = false;
    });
  },
);

// Debounced autosave. The first change creates the concept (once there is a body);
// later changes update it by id.
function targetDraftFields() {
  const t = target.value;
  if (!t) {
    return { channelId: null, channelType: null, channelDisplayName: null, teamDisplayName: null, dmUserId: null, dmDisplayName: null };
  }
  if (t.kind === 'person') {
    return { channelId: null, channelType: null, channelDisplayName: null, teamDisplayName: null, dmUserId: t.mm_user_id, dmDisplayName: t.display_name };
  }
  return { channelId: t.channel_id, channelType: t.channel_type, channelDisplayName: t.display_name, teamDisplayName: t.team_display_name, dmUserId: null, dmDisplayName: null };
}
function draftSnapshot(): PutNewMessageDraftArgs {
  return { content: content.value, fileRefs: [...doneRefs.value], accountId: accountId.value, ...targetDraftFields() };
}
// One send/schedule attempt: which concept it consumed and how it ended. The
// concept stays alive as the safety net until the attempt definitively succeeds.
interface AttemptCtx {
  draftId: string | null;
  state: 'pending' | 'sent' | 'kept';
}

// Set when a send/schedule happens while the autosave-create is still in
// flight: the created row belongs to that attempt (adopted as its safety net,
// or dropped when the message was already delivered).
let adoptCreate: { gen: number; ctx: AttemptCtx; attempt: string } | null = null;

// Resolves with the id of the concept the in-flight autosave-create produces, or
// null when it fails. Only the emptied-cleanup below uses it: emptying the editor
// while the create is still running would otherwise leave the row behind.
let createPromise: Promise<string | null> | null = null;

// Set by the send and schedule paths, which delete the row themselves. Without it
// their resetLocal() would read as "the user emptied this".
let draftConsumed = false;

// Session-guarded: a failure resolving after close/switch must not surface in
// (or clear the error of) the concept that is open by then.
function noteSaveResult(gen: number, err?: unknown): void {
  if (gen !== session) return;
  if (err === undefined) {
    saveError.value = null;
    return;
  }
  saveError.value = err instanceof ApiError ? err.message : 'netwerkfout';
}

function createDraftRow(): void {
  creating = true;
  const createdIn = session;
  let settleCreate: (id: string | null) => void = () => {};
  createPromise = new Promise<string | null>((resolve) => {
    settleCreate = resolve;
  });
  createDraft.mutate(draftSnapshot(), {
    onSettled: () => {
      creating = false;
      settleCreate(null);
      createPromise = null;
    },
    onError: (err) => noteSaveResult(createdIn, err),
    onSuccess: (data) => {
      noteSaveResult(createdIn);
      settleCreate(data.id);
      const a = adoptCreate;
      if (a && a.gen === createdIn) {
        adoptCreate = null;
        if (a.ctx.state === 'sent') {
          // The message already went out; the row would be an orphan copy.
          deleteDraft.mutate(data.id);
          return;
        }
        adoptAttemptKey(data.id, a.attempt);
        a.ctx.draftId = data.id;
        if (a.ctx.state === 'pending') lockPendingDraft(data.id);
        if (session === createdIn && currentDraftId.value === null) currentDraftId.value = data.id;
        return;
      }
      // Adopt the id only within the session that started the create; an
      // abandoned session's row simply stays behind as a concept.
      if (session === createdIn && currentDraftId.value === null) currentDraftId.value = data.id;
    },
  });
}

function persistDraft(gen: number): void {
  // Armed in an older composer session (closed, reset or switched concept
  // since): saving now would write stale state onto the wrong draft.
  if (gen !== session) return;
  const id = currentDraftId.value;
  if (id !== null) {
    updateDraft.mutate(
      { id, ...draftSnapshot() },
      {
        onSuccess: () => noteSaveResult(gen),
        onError: (err) => noteSaveResult(gen, err),
      },
    );
    return;
  }
  // No concept row yet: create one only when there is something worth keeping, and
  // never twice - wait for the in-flight create to hand back its id.
  if (content.value.trim().length === 0 && doneRefs.value.length === 0) return;
  if (creating) {
    saveTimer = setTimeout(() => persistDraft(gen), 300);
    return;
  }
  createDraftRow();
}
watch([content, target, accountId, doneRefs], () => {
  if (!props.open || !seeded) return;
  if (seedEcho) {
    // seedFromDraft echoing the server state: nothing to save, and not a user
    // edit (the attempt key must survive for a retry).
    seedEcho = false;
    return;
  }
  // The user changed the message: it is a new logical attempt.
  if (currentDraftId.value) clearAttemptKey(currentDraftId.value);
  // While a schedule request is in flight the draft is about to be consumed;
  // do not arm a save that could race the delete.
  if (createScheduled.isPending.value) return;
  if (saveTimer) clearTimeout(saveTimer);
  const gen = session;
  saveTimer = setTimeout(() => persistDraft(gen), 500);
});

const hasBody = computed(() => content.value.trim().length > 0 || doneRefs.value.length > 0);
const accountOk = computed(() => chosenAccount.value?.status === 'ok');
const canSend = computed(
  () =>
    !!accountId.value &&
    accountOk.value &&
    !!target.value &&
    hasBody.value &&
    uploadingCount.value === 0 &&
    erroredFiles.value.length === 0,
);
const sendDisabledReason = computed(() => {
  if (!accountId.value || !accountOk.value) return 'Dit account is niet (meer) gekoppeld. Koppel het opnieuw in Instellingen.';
  if (!target.value) return 'Kies eerst een kanaal of persoon.';
  if (!hasBody.value) return 'Typ een bericht of voeg een bijlage toe.';
  if (uploadingCount.value > 0) return 'Wacht tot de bijlagen klaar zijn met uploaden.';
  if (erroredFiles.value.length > 0) return attachmentStatus.value;
  return '';
});

function resetLocal() {
  // Stop autosave FIRST: flip the guard and drop any pending debounce before we
  // blank the fields, or the watcher would persist an empty draft ~500ms later.
  session += 1;
  seeded = false;
  creating = false;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  content.value = '';
  target.value = null;
  currentDraftId.value = null;
  clear();
  errorMsg.value = null;
  saveError.value = null;
}

function close() {
  emit('close');
}

function discardEmptied(id: string): void {
  scheduleDelayedDiscard({
    key: discardKeyFor({ id, card_id: null }),
    silent: true,
    fire: () => deleteDraft.mutateAsync(id),
  });
  void qc.invalidateQueries({ queryKey: outgoingQk.drafts });
}

// This composer has no discard button; emptying it is the discard, the same way
// the reply bar does it:
//
// - content -> the concept lives, and a pending cleanup is taken back.
// - empty -> clean the concept up after the same 10s window, silently: the user
//   is mid-edit and did not ask for a message. Typing again is the undo.
watch([content, doneRefs], ([text, refs]) => {
  if (!props.open) return;
  const id = currentDraftId.value;
  if (text.trim() || refs.length > 0) {
    draftConsumed = false;
    if (id) cancelDelayedDiscard(discardKeyFor({ id, card_id: null }));
    return;
  }
  if (draftConsumed) return;
  // Stop the debounced PUT before it writes an empty body onto the row we are
  // about to delete.
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (id) {
    discardEmptied(id);
    return;
  }
  // Nothing persisted and nothing on its way: there is nothing to clean up.
  const inFlight = createPromise;
  if (!inFlight) return;
  void inFlight.then((createdId) => {
    if (createdId) discardEmptied(createdId);
  });
});


function onFileInput(e: Event) {
  const input = e.target as HTMLInputElement;
  addFilesUpToCap(Array.from(input.files ?? []), (m) => (errorMsg.value = m));
  input.value = '';
}

function onPaste(e: ClipboardEvent): void {
  takePastedFiles(e, (incoming) => addFilesUpToCap(incoming, (m) => (errorMsg.value = m)));
}

// Undo or failure: the concept stays behind under Concepten and is editable again.
function releaseAttempt(ctx: AttemptCtx): void {
  ctx.state = 'kept';
  if (ctx.draftId) unlockPendingDraft(ctx.draftId);
}

// Start an attempt: capture the concept id (locking it against edits elsewhere)
// and the idempotency key, and make sure a concept row exists as the safety net,
// adopting the autosave-create when one is still in flight.
function beginAttempt(): AttemptCtx & { attempt: string } {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const ctx: AttemptCtx & { attempt: string } = {
    draftId: currentDraftId.value,
    state: 'pending',
    attempt: '',
  };
  ctx.attempt = ctx.draftId ? attemptKeyFor(ctx.draftId) : newIdempotencyKey();
  if (ctx.draftId) {
    lockPendingDraft(ctx.draftId);
  } else {
    adoptCreate = { gen: session, ctx, attempt: ctx.attempt };
    if (!creating) createDraftRow();
  }
  return ctx;
}

// The attempt delivered the message: the concept it consumed can go.
function finishAttempt(ctx: AttemptCtx): void {
  ctx.state = 'sent';
  draftConsumed = true;
  if (ctx.draftId) {
    unlockPendingDraft(ctx.draftId);
    clearAttemptKey(ctx.draftId);
    deleteDraft.mutate(ctx.draftId);
  }
}

function handleSend() {
  if (!canSend.value || createScheduled.isPending.value || !accountId.value || !target.value) {
    return;
  }
  const acct = accountId.value;
  const t = target.value;
  const body = content.value;
  const refs = [...doneRefs.value];
  const isPerson = t.kind === 'person';
  // The concept stays alive as the safety net through the undo window: locked
  // against editing, deleted only after the POST succeeds. The attempt key is
  // reused on a retry of the same content, so Mattermost can dedupe.
  const ctx = beginAttempt();

  scheduleDelayedSend({
    key: ctx.attempt,
    message: 'Bericht wordt verzonden...',
    fire: async () => {
      const sent = await sendMessage.mutateAsync({
        accountId: acct,
        content: body,
        channelId: isPerson ? null : t.channel_id,
        dmUserId: isPerson ? t.mm_user_id : null,
        fileRefs: refs,
        pendingPostId: ctx.attempt,
      });
      finishAttempt(ctx);
      void qc.invalidateQueries({ queryKey: unreadQk.channelPosts(acct, sent.channel_id) });
      notificationBus.add({ message: 'Bericht verzonden.', variant: 'success' });
    },
    onCancel: () => releaseAttempt(ctx),
    onError: () => {
      releaseAttempt(ctx);
      notificationBus.add({
        message: 'Verzenden mislukt. Je concept staat onder Concepten; probeer het opnieuw.',
        variant: 'critical',
      });
    },
  });

  // Optimistically close; the notification holds the undo window.
  resetLocal();
  close();
}

// Ctrl/Cmd+Shift+Enter (MessageEditor's `schedule` emit): same wiring as
// ReplyComposer, which carries the rationale.
function openScheduleFromShortcut(): void {
  sendButtonRef.value?.openSchedule();
}

function handleSchedule(args: { iso: string }) {
  if (!canSend.value || createScheduled.isPending.value || !accountId.value || !target.value) {
    return;
  }
  const t = target.value;
  const isPerson = t.kind === 'person';
  // The user can close the overlay and open another concept while this request
  // is in flight: ctx pins the concept consumed by THIS attempt, gen pins the
  // session so the callbacks leave a newer session alone.
  const ctx = beginAttempt();
  const gen = session;
  createScheduled.mutate(
    {
      accountId: accountId.value,
      content: content.value,
      scheduledAt: args.iso,
      channelId: isPerson ? null : t.channel_id,
      dmUserId: isPerson ? t.mm_user_id : null,
      fileRefs: [...doneRefs.value],
      idempotencyKey: ctx.attempt,
    },
    {
      onSuccess: () => {
        // Scheduling consumes the draft, like send does - otherwise it lingers
        // under Concepten next to the scheduled copy.
        finishAttempt(ctx);
        notificationBus.add({ message: 'Bericht ingepland.', variant: 'success' });
        if (gen === session) {
          resetLocal();
          close();
        }
      },
      onError: () => {
        releaseAttempt(ctx);
        if (gen === session) {
          errorMsg.value = 'Inplannen mislukt. Probeer het opnieuw.';
        } else {
          notificationBus.add({
            message: 'Inplannen mislukt. Het concept staat onder Concepten.',
            variant: 'critical',
          });
        }
      },
    },
  );
}

const noAccount = computed(() => mattermostAccounts.value.length === 0);

// nldd-window sets its own initial focus after showModal(), which would take a
// nextTick focus straight back; Modal's `open` fires after that.
function onModalOpen(): void {
  if (focusEditorOnOpen) editorRef.value?.focus();
}
</script>

<template>
  <Modal
    v-if="open"
    title="Nieuw bericht"
    labelledby="compose-title"
    size="lg"
    @close="close"
    @open="onModalOpen"
  >
    <div
      :class="$style.fields"
      data-testid="compose-fields"
      v-on="dropzoneEvents"
      @paste="onPaste"
    >
      <AttachmentDropOverlay v-if="isDraggingFile" />
      <p
        v-if="noAccount"
        :class="$style.notice"
      >
        Koppel eerst een Mattermost-account om een bericht te kunnen sturen.
      </p>

      <template v-else>
        <nldd-form-field
          v-if="mattermostAccounts.length > 1"
          label="Server"
          :class="$style.metaField"
        >
          <nldd-dropdown>
            <select v-model="accountId">
              <option
                v-for="a in mattermostAccounts"
                :key="a.id"
                :value="a.id"
              >
                {{ a.label }}
              </option>
            </select>
          </nldd-dropdown>
        </nldd-form-field>

        <TargetPicker
          ref="targetPickerRef"
          v-model="target"
          :account-id="accountId"
          :class="$style.metaField"
        />

        <div :class="$style.messageField">
          <span :class="$style.fieldLabel">Bericht</span>
          <MessageEditor
            ref="editorRef"
            :value="content"
            :rows="COMPOSER_WORKSPACE_ROWS"
            :disabled="createScheduled.isPending.value"
            :mentions="mentions"
            :channels="channels"
            :mention-unavailable-hint="mentionHint"
            accessible-label="Bericht"
            placeholder="Schrijf je bericht..."
            :on-attach="handleFilePick"
            @change="content = $event"
            @submit="handleSend"
            @schedule="openScheduleFromShortcut"
          >
            <template #between>
              <input
                ref="fileInputRef"
                type="file"
                multiple
                hidden
                @change="onFileInput"
              >
              <AttachmentChipList
                :files="files"
                @remove="removeFile"
                @retry="retry"
              />
              <!-- Persistent live region: stays in the DOM so polite announcements fire. -->
              <p
                :class="attachmentStatus ? $style.status : 'visually-hidden'"
                role="status"
                aria-live="polite"
              >
                {{ attachmentStatus }}
              </p>
              <p
                v-if="errorMsg"
                :class="$style.error"
                role="alert"
              >
                {{ errorMsg }}
              </p>
            </template>
            <template #actions>
              <SendButton
                ref="sendButtonRef"
                :on-send="handleSend"
                :on-schedule="handleSchedule"
                :disabled="!canSend || createScheduled.isPending.value"
                :schedule-disabled-reason="sendDisabledReason"
                :is-sending="sendMessage.isPending.value || createScheduled.isPending.value"
              />
            </template>
          </MessageEditor>
        </div>
        <SavedIndicator :error="saveError" />
      </template>
    </div>
  </Modal>
</template>

<style module>
.fields {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-12);
}

/* Server + "Aan" hold short values (a server / channel name), so cap them
   instead of stretching across the wide modal; the message field stays full
   width. align-items:stretch keeps them left-aligned at this width. */
.messageField {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
}

.fieldLabel {
  font-weight: var(--primitives-font-weight-body-medium);
}

.metaField {
  max-width: 32rem;
}

.status {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
  margin: 0;
}

.error {
  color: var(--semantics-content-critical-color);
  margin: 0;
}

.footer {
  display: flex;
  justify-content: flex-end;
}

.notice {
  color: var(--semantics-content-secondary-color);
}
</style>
