<!--
  HTML-attachment preview.

  Security model (see docs/superpowers/specs/2026-07-08-file-previews-design.md):
  - The default view IS the safe preview: an <iframe sandbox="allow-scripts">
    WITHOUT allow-same-origin -> opaque origin, no access to cookies/API/
    localStorage. The backend (?preview=html) also sets a strict CSP (sandbox +
    no network), so a self-contained report renders but cannot exfiltrate.
  - "Nieuw tabblad" opens that same ?preview=html endpoint. The CSP `sandbox`
    directive forces an opaque origin even on top-level navigation, so the
    report renders yet still cannot reach the Waggle session.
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

const baseUrl = computed(
  () => `/api/mm/file/${props.fileId}?account_id=${props.accountId ?? ''}`,
);
</script>

<template>
  <!-- sandbox WITHOUT allow-same-origin: opaque origin, no session access -->
  <FramePreviewModal
    kind="HTML"
    :name="filename || 'bijlage.html'"
    :src="`${baseUrl}&preview=html`"
    :download-href="`${baseUrl}&disposition=attachment`"
    sandbox="allow-scripts"
    :on-close="onClose"
  />
</template>
