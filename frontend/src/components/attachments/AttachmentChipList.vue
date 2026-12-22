<!--
  Pending-upload chips for a composer: one pill per file with an image thumbnail
  (or a paperclip icon when there is no client-side preview), an uploading
  spinner, a non-color error cue, and retry/remove controls. Shared by
  ReplyComposer and ComposeOverlay so both render attachments identically.
-->
<script setup lang="ts">
import type { UploadFile } from '../../composables/useFileUpload';

defineProps<{ files: UploadFile[] }>();
const emit = defineEmits<{ remove: [localId: string]; retry: [localId: string] }>();
</script>

<template>
  <div
    v-if="files.length > 0"
    :class="$style.list"
  >
    <nldd-tooltip
      v-for="f in files"
      :key="f.localId"
      :text="f.error ?? ''"
    >
      <span
        :class="$style.chip"
        :data-status="f.status"
      >
        <img
          v-if="f.previewUrl"
          :class="$style.chipThumb"
          :src="f.previewUrl"
          alt=""
        >
        <nldd-icon
          v-else
          icon="paperclip"
          size="16"
          aria-hidden="true"
        />
        {{ f.name }}
        <nldd-activity-indicator
          v-if="f.status === 'uploading'"
          size="16"
          aria-hidden="true"
        />
        <!-- Non-color cue for the error state (WCAG 1.4.1): a text label, not only the tint. -->
        <span
          v-if="f.status === 'error'"
          :class="$style.chipError"
        >
          Mislukt
        </span>
        <nldd-button
          v-if="f.status === 'error'"
          size="xs"
          appearance="neutral-transparent"
          text="Opnieuw"
          :accessible-label="`Opnieuw uploaden: ${f.name}`"
          @click="emit('retry', f.localId)"
        />
        <nldd-icon-button
          size="xs"
          appearance="neutral-transparent"
          icon="dismiss-small"
          :accessible-label="`Verwijder ${f.name}`"
          @click="emit('remove', f.localId)"
        />
      </span>
    </nldd-tooltip>
  </div>
</template>

<style module>
.list {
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
  font-size: var(--primitives-font-size-80);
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

.chipError {
  color: var(--semantics-content-critical-color);
  font-weight: var(--primitives-font-weight-body-bold);
}
</style>
