<!--
  An attachment the row already held is only unhooked here: the PATCH frees it
  once the change is saved, so closing without saving leaves the row intact.
  Only uploads made in this dialog are freed straight away.
-->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';

import { api } from '../../api/client';
import { fetchChannelCandidates, fetchChannelMentionCandidates } from '../../api/mmCompose';
import {
  holdScheduledForEdit,
  releaseScheduledEditHold,
  usePatchScheduled,
} from '../../api/outgoingPosts';
import { useFileDropzone } from '../../composables/useFileDropzone';
import { useMessageComposer } from '../../composables/useMessageComposer';
import { useNow } from '../../composables/useNow';
import { isOverdue } from '../../lib/editHold';
import { formatScheduleLabel, schedulePresets } from '../../lib/scheduledTime';
import type {
  ChannelCandidate,
  ChannelSource,
  MentionCandidate,
  MentionSource,
  ScheduledPost,
} from '../../types/api';
import AttachmentChipList from '../attachments/AttachmentChipList.vue';
import AttachmentDropOverlay from '../attachments/AttachmentDropOverlay.vue';
import MessageEditor from '../composer/MessageEditor.vue';
import { useCardTypeahead } from '../composer/replyTarget';
import Modal from '../Modal.vue';
import TimePresetPicker from './TimePresetPicker.vue';

const EDIT_HOLD_RENEW_MS = 60_000;

const props = defineProps<{
  post: ScheduledPost;
  onClose: () => void;
}>();

const qc = useQueryClient();
const now = useNow();

const scheduledAt = ref(props.post.scheduled_at ?? null);
const timeChanged = computed(() => scheduledAt.value !== (props.post.scheduled_at ?? null));
const overdue = computed(() =>
  isOverdue({ ...props.post, scheduled_at: scheduledAt.value }, now.value),
);
const showTimePicker = ref(false);
const timeTriggerRef = ref<HTMLElement | null>(null);

function pickTime(iso: string): void {
  scheduledAt.value = iso;
  showTimePicker.value = false;
}
const patch = usePatchScheduled();

const content = ref(props.post.content);
const errorMsg = ref<string | null>(null);
const tooLate = ref(false);

let released = false;
let renewTimer: ReturnType<typeof setInterval> | undefined;

function stopRenewing(): void {
  clearInterval(renewTimer);
  renewTimer = undefined;
}

function hold(): void {
  holdScheduledForEdit(props.post.id).catch((err: unknown) => {
    stopRenewing();
    tooLate.value = true;
    errorMsg.value =
      (err as Error).message || 'Bewerken kan niet meer: dit bericht wordt nu verzonden.';
  });
}

function release(): void {
  stopRenewing();
  if (released) return;
  released = true;
  releaseScheduledEditHold(props.post.id).catch(() => {});
}

onMounted(() => {
  hold();
  renewTimer = setInterval(hold, EDIT_HOLD_RENEW_MS);
});
onUnmounted(release);

const {
  files,
  seedDone,
  removeFile,
  retry,
  doneRefs,
  uploadingCount,
  erroredFiles,
  attachmentStatus,
  addFilesUpToCap,
} = useMessageComposer();
seedDone(props.post.files);
const heldRefs = new Set(props.post.files.map((f) => f.ref));

function onRemove(localId: string): void {
  const f = files.value.find((x) => x.localId === localId);
  if (f?.ref && heldRefs.has(f.ref)) {
    files.value = files.value.filter((x) => x.localId !== localId);
  } else {
    removeFile(localId);
  }
}

const { isDraggingFile, events: dropzoneEvents } = useFileDropzone((incoming) =>
  addFilesUpToCap(incoming, (m) => (errorMsg.value = m)),
);
const fileInputRef = ref<HTMLInputElement | null>(null);
function onFileInput(e: Event): void {
  const input = e.target as HTMLInputElement;
  addFilesUpToCap(Array.from(input.files ?? []), (m) => (errorMsg.value = m));
  input.value = '';
}

function useChannelTypeahead(accountId: string | null, channelId: string | null) {
  async function mentionFetch(q: string): Promise<MentionCandidate[]> {
    if (!accountId || !channelId) return [];
    return qc.fetchQuery({
      queryKey: ['channel-mention-candidates', accountId, channelId, q] as const,
      queryFn: () => fetchChannelMentionCandidates(accountId, channelId, q),
      staleTime: 1_000,
      retry: false,
    });
  }
  async function channelFetch(q: string): Promise<ChannelCandidate[]> {
    if (!accountId) return [];
    return qc.fetchQuery({
      queryKey: ['channel-candidates', accountId, channelId, q] as const,
      queryFn: () => fetchChannelCandidates(accountId, channelId, q),
      staleTime: 1_000,
      retry: false,
    });
  }
  return {
    mentions: computed<MentionSource>(() => ({ fetch: mentionFetch, accountId })),
    channels: computed<ChannelSource>(() => ({ fetch: channelFetch })),
  };
}
// A card row stores no channel of its own; its card resolves the candidates.
const { mentions, channels } = props.post.card_id
  ? useCardTypeahead(props.post.card_id, props.post.account_id ?? null)
  : useChannelTypeahead(props.post.account_id ?? null, props.post.channel_id ?? null);

const canSave = computed(
  () =>
    !tooLate.value &&
    !patch.isPending.value &&
    uploadingCount.value === 0 &&
    erroredFiles.value.length === 0 &&
    (content.value.trim() !== '' || doneRefs.value.length > 0),
);

async function save(): Promise<void> {
  if (!canSave.value) return;
  errorMsg.value = null;
  try {
    await patch.mutateAsync({
      id: props.post.id,
      content: content.value,
      fileRefs: doneRefs.value,
      scheduledAt: timeChanged.value ? scheduledAt.value ?? undefined : undefined,
    });
    release();
    props.onClose();
  } catch (err) {
    errorMsg.value = (err as Error).message || 'Opslaan is mislukt. Probeer het opnieuw.';
  }
}

// Uploads from this dialog that the row never got: nothing else frees them
// before the 7-day sweep.
function discard(): void {
  release();
  for (const f of files.value) {
    if (f.ref && !heldRefs.has(f.ref)) void api.delete(`/api/outgoing-files/${f.ref}`).catch(() => {});
  }
  props.onClose();
}
</script>

<template>
  <!-- Opened from the card modal it would inherit that modal's
       --modal-body-padding: 0; `initial` restores Modal's own default. -->
  <Modal
    title="Ingepland bericht bewerken"
    size="lg"
    :style="{ '--modal-body-padding': 'initial' }"
    @close="discard"
  >
    <nldd-container
      gap="12"
      :class="$style.fields"
      v-on="dropzoneEvents"
    >
      <AttachmentDropOverlay v-if="isDraggingFile" />
      <nldd-banner
        v-if="overdue && scheduledAt"
        data-test="overdue-warning"
        variant="warning"
        size="sm"
        :text="`Dit bericht had om ${formatScheduleLabel(scheduledAt)} verstuurd moeten worden. Kies welke versie nu weggaat. Sluit je dit venster, dan gaat de oorspronkelijke versie.`"
      />
      <nldd-container
        v-if="scheduledAt"
        layout="wrap"
        gap="8"
        vertical-alignment="center"
      >
        <span v-if="!overdue">
          {{ timeChanged ? 'Wordt na opslaan verzonden op' : 'Wordt verzonden op' }}
          {{ formatScheduleLabel(scheduledAt) }}.
        </span>
        <nldd-button
          ref="timeTriggerRef"
          size="sm"
          appearance="neutral-tinted"
          text="Tijdstip wijzigen"
          @click="showTimePicker = !showTimePicker"
        />
        <TimePresetPicker
          v-if="showTimePicker"
          :presets="schedulePresets()"
          anchor="below-right"
          dialog-label="Tijdstip wijzigen"
          submit-label="Kies tijdstip"
          :trigger-ref="timeTriggerRef"
          @select="pickTime"
          @close="showTimePicker = false"
        />
      </nldd-container>
      <MessageEditor
        :value="content"
        :rows="6"
        :disabled="patch.isPending.value"
        :mentions="mentions"
        :channels="channels"
        accessible-label="Bericht"
        :on-attach="() => fileInputRef?.click()"
        @change="content = $event"
        @submit="save"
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
            @remove="onRemove"
            @retry="retry"
          />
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
      </MessageEditor>
    </nldd-container>
    <template #actions>
      <nldd-button-group orientation="horizontal">
        <nldd-button
          appearance="primary"
          :text="overdue ? 'Opslaan en versturen' : 'Opslaan'"
          :disabled="!canSave || undefined"
          :loading="patch.isPending.value || undefined"
          @click="save"
        />
        <nldd-button
          appearance="secondary"
          :text="overdue ? 'Oorspronkelijke versie versturen' : 'Annuleren'"
          @click="discard"
        />
      </nldd-button-group>
    </template>
  </Modal>
</template>

<style module>
/* AttachmentDropOverlay covers its nearest positioned ancestor. */
.fields {
  position: relative;
}

.status {
  margin: 0;
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
}

.error {
  margin: 0;
  color: var(--semantics-content-critical-color);
}
</style>
