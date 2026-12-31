<!--
  In-page PDF preview. PDFs are inline-safe (the backend serves them with
  Content-Disposition: inline) and the browser renders them in its own
  sandboxed PDF viewer, so no risk warning is needed - unlike HTML.

  Chrome comes from Modal.vue, like every other dialog: same header geometry,
  same close button, same width as the HTML and text previews. `height` is the
  one thing this viewer sets itself - an iframe has no intrinsic height.
-->
<script setup lang="ts">
import { computed } from 'vue';

import Modal from '../Modal.vue';
import { pdfInlineUrl } from './officePreview';
import PdfFrame from './PdfFrame.vue';
import PreviewHeader from './PreviewHeader.vue';

const props = defineProps<{
  fileId: string;
  accountId?: string | null;
  filename?: string;
  onClose: () => void;
}>();

const inlineUrl = computed(() => pdfInlineUrl(props.fileId, props.accountId, props.filename));
const downloadUrl = computed(() => `${inlineUrl.value}&disposition=attachment`);
const name = computed(() => props.filename || 'bijlage.pdf');

function openInNewTab() {
  window.open(inlineUrl.value, '_blank', 'noopener,noreferrer');
}
</script>

<template>
  <Modal
    size="lg"
    close-size="md"
    height="90vh"
    :style="{
      '--modal-body-padding': '0',
      '--modal-header-block-end': 'var(--primitives-space-16)',
    }"
    :accessible-label="`PDF-voorvertoning ${name}`"
    @close="onClose"
  >
    <template #header>
      <PreviewHeader :name="name">
        <nldd-toolbar-item slot="end">
          <nldd-button
            appearance="neutral-transparent"
            start-icon="download"
            text="Download"
            :href="downloadUrl"
          />
          <nldd-menu-item
            slot="overflow"
            icon="download"
            text="Download"
            :href="downloadUrl"
          />
        </nldd-toolbar-item>
        <nldd-toolbar-item slot="end">
          <nldd-button
            appearance="neutral-transparent"
            start-icon="external-link"
            text="Nieuw tabblad"
            @click="openInNewTab"
          />
          <nldd-menu-item
            slot="overflow"
            icon="external-link"
            text="Nieuw tabblad"
            @select="openInNewTab"
          />
        </nldd-toolbar-item>
      </PreviewHeader>
    </template>

    <PdfFrame
      :src="inlineUrl"
      title="PDF-voorvertoning"
    />
  </Modal>
</template>
