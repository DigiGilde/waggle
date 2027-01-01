<!--
  The window around a preview the browser draws itself, in an <iframe>: a PDF or
  an HTML report. Chrome comes from Modal.vue, like every other dialog. `height`
  is the one thing set here, because an iframe has no intrinsic height.
-->
<script setup lang="ts">
import Modal from '../Modal.vue';
import PreviewHeader from './PreviewHeader.vue';

const props = defineProps<{
  kind: 'HTML' | 'PDF';
  name: string;
  src: string;
  downloadHref: string;
  /** Required, so that nobody leaves the sandbox out without saying so. */
  sandbox: string | null;
  onClose: () => void;
}>();

function openInNewTab() {
  window.open(props.src, '_blank', 'noopener,noreferrer');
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
    :accessible-label="`${kind}-voorvertoning ${name}`"
    @close="onClose"
  >
    <template #header>
      <PreviewHeader :name="name">
        <nldd-toolbar-item slot="end">
          <nldd-button
            appearance="neutral-transparent"
            start-icon="download"
            text="Download"
            :href="downloadHref"
          />
          <nldd-menu-item
            slot="overflow"
            icon="download"
            text="Download"
            :href="downloadHref"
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
      :src="src"
      :sandbox="sandbox ?? undefined"
      :class="$style.frame"
      :data-kind="kind"
      :title="`${kind}-voorvertoning`"
    />
  </Modal>
</template>

<style module>
/* `display: block` is load-bearing: an iframe is an inline replaced element, so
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

/* A report that sets no background counts on a white page. */
.frame[data-kind='HTML'] {
  background: white;
}
</style>
