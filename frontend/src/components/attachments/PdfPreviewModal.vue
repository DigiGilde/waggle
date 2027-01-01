<!--
  In-page PDF preview. PDFs are inline-safe (the backend serves them with
  Content-Disposition: inline) and the browser renders them in its own
  sandboxed PDF viewer, so no risk warning is needed - unlike HTML.
-->
<script setup lang="ts">
import { computed } from 'vue';

import FramePreviewModal from './FramePreviewModal.vue';

const props = defineProps<{
  fileId: string;
  accountId?: string | null;
  filename?: string;
  onClose: () => void;
}>();

// The trailing filename segment is what the browser's built-in PDF viewer
// shows as its title (it ignores Content-Disposition there). Accepted
// trade-off: the name lands in access logs (see security.md).
const name = computed(() => props.filename || 'bijlage.pdf');
const inlineUrl = computed(
  () => `/api/mm/file/${props.fileId}/${encodeURIComponent(name.value)}?account_id=${props.accountId ?? ''}`,
);
</script>

<template>
  <FramePreviewModal
    kind="PDF"
    :name="name"
    :src="inlineUrl"
    :download-href="`${inlineUrl}&disposition=attachment`"
    :sandbox="null"
    :on-close="onClose"
  />
</template>
