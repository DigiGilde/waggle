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

  Chrome comes from Modal.vue, like every other dialog: same header geometry,
  same close button, same width as the PDF and text previews. `height` is the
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

const baseUrl = computed(
  () => `/api/mm/file/${props.fileId}?account_id=${props.accountId ?? ''}`,
);
const previewUrl = computed(() => `${baseUrl.value}&preview=html`);
const downloadUrl = computed(() => `${baseUrl.value}&disposition=attachment`);
const name = computed(() => props.filename || 'bijlage.html');

function openInNewTab() {
  window.open(previewUrl.value, '_blank', 'noopener,noreferrer');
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
    :accessible-label="`HTML-voorvertoning ${name}`"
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

    <!-- sandbox WITHOUT allow-same-origin: opaque origin, no session access -->
    <iframe
      :src="previewUrl"
      sandbox="allow-scripts"
      :class="$style.frame"
      title="HTML-voorvertoning"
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
  background: white;
}
</style>
