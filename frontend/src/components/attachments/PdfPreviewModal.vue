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
import PreviewHeader from './PreviewHeader.vue';

const props = defineProps<{
  fileId: string;
  accountId?: string | null;
  filename?: string;
  onClose: () => void;
}>();

// The trailing filename segment is what the browser's built-in PDF viewer
// shows as its title (it ignores Content-Disposition there). Accepted
// trade-off: the name lands in access logs (see security.md).
const namePart = computed(() => encodeURIComponent(props.filename || 'bijlage.pdf'));
const inlineUrl = computed(
  () => `/api/mm/file/${props.fileId}/${namePart.value}?account_id=${props.accountId ?? ''}`,
);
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

    <iframe
      :src="inlineUrl"
      :class="$style.frame"
      title="PDF-voorvertoning"
    />
  </Modal>
</template>

<style module>
/* Only the frame needs CSS: an iframe has no intrinsic height, so it has to be
   told to fill the modal's body. The chrome around it carries none.

   `display: block` is load-bearing: an iframe is an inline replaced element, so
   its line box adds descender space below it. Measured with height:100% in the
   modal's scroll region: scrollHeight 628 against clientHeight 621, and
   scrolling those 7px reveals a strip of the modal surface under the document -
   a light line in dark mode, where the surface is lighter than a dark report. */
.frame {
  display: block;
  border: 0;
  width: 100%;
  height: 100%;
  background: var(--semantics-surfaces-tinted-background-color);
}
</style>
