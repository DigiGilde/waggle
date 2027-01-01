<!--
  The attachments of a message being written, the same in every composer: a chip
  per file, what the uploads are doing and what went wrong. Holds the file input
  too, which `open()` opens for the paperclip in the toolbar.
-->
<script setup lang="ts">
import { computed, ref } from 'vue';

import type { UploadFile } from '../../composables/useFileUpload';
import AttachmentChipList from './AttachmentChipList.vue';

const props = defineProps<{
  files: UploadFile[];
  /** `attachmentStatus` of useMessageComposer. */
  status: string;
  error: string | null;
}>();

const emit = defineEmits<{
  add: [files: File[]];
  remove: [localId: string];
  retry: [localId: string];
}>();

const inputRef = ref<HTMLInputElement | null>(null);
const failed = computed(() => props.files.some((f) => f.status === 'error'));

function onPick(): void {
  const input = inputRef.value;
  if (!input) return;
  emit('add', Array.from(input.files ?? []));
  // The same file can be picked again after it was removed.
  input.value = '';
}

defineExpose({ open: () => inputRef.value?.click() });
</script>

<template>
  <input
    ref="inputRef"
    type="file"
    multiple
    hidden
    @change="onPick"
  >
  <AttachmentChipList
    :files="files"
    @remove="emit('remove', $event)"
    @retry="emit('retry', $event)"
  />
  <!-- Both lines stay in the DOM while empty: a screen reader only announces a
       text that appears in a live region it already knows. -->
  <nldd-container padding-inline="8">
    <nldd-text
      size="sm"
      :color="failed ? 'critical' : 'secondary'"
    >
      <p
        role="status"
        aria-live="polite"
      >
        {{ status }}
      </p>
    </nldd-text>
    <nldd-text
      size="sm"
      color="critical"
    >
      <p role="alert">{{ error }}</p>
    </nldd-text>
  </nldd-container>
</template>
