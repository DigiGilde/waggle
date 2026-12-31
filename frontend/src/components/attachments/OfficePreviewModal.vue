<!--
  Office preview: the backend converts to PDF, which is fetched and framed as a
  blob: URL (needs frame-src blob: in both CSPs), so failures show a message
  here. Where canEmbedPdf is false the card opens the endpoint in a tab instead.
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';

import Modal from '../Modal.vue';
import PdfFrame from './PdfFrame.vue';
import PreviewHeader from './PreviewHeader.vue';
import { loadPdfPreview } from '../../lib/pdfPreviewCache';
import {
  MAX_PREVIEW_SOURCE_BYTES,
  type PreviewFailure,
  TOO_LARGE_FAILURE,
  pdfPreviewFetchUrl,
  pdfPreviewUrl,
  previewFailure,
} from './officePreview';

const SLOW_AFTER_MS = 8000;

const props = defineProps<{
  fileId: string;
  accountId?: string | null;
  filename?: string;
  size?: number | null;
  onClose: () => void;
}>();

const name = computed(() => props.filename || 'bijlage');
const previewUrl = computed(() => pdfPreviewUrl(props.fileId, name.value, props.accountId));
const downloadUrl = computed(
  () => `/api/mm/file/${props.fileId}?account_id=${props.accountId ?? ''}&disposition=attachment`,
);

const pdfUrl = ref<string | null>(null);
const failure = ref<PreviewFailure | null>(
  (props.size ?? 0) > MAX_PREVIEW_SOURCE_BYTES ? TOO_LARGE_FAILURE : null,
);
const slow = ref(false);
const stage = ref<HTMLElement | null>(null);
const retryButton = ref<(HTMLElement & { updateComplete?: Promise<unknown> }) | null>(null);
let controller: AbortController | null = null;

async function load() {
  controller?.abort();
  const own = (controller = new AbortController());
  failure.value = null;
  slow.value = false;
  const timer = setTimeout(() => (slow.value = true), SLOW_AFTER_MS);
  try {
    pdfUrl.value = await loadPdfPreview(
      {
        accountId: props.accountId,
        fileId: props.fileId,
        url: pdfPreviewFetchUrl(props.fileId, props.accountId),
      },
      own.signal,
    );
  } catch (e) {
    if (own.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) return;
    failure.value = previewFailure(e);
  } finally {
    clearTimeout(timer);
  }
}

// The retry button leaves the DOM when the retry starts, and focus would fall
// out of the dialog with it.
async function retry() {
  stage.value?.focus();
  await load();
  if (failure.value?.retryable && document.activeElement === stage.value) {
    await nextTick();
    // A new Lit element has no shadow DOM to focus into until it has rendered.
    await retryButton.value?.updateComplete;
    retryButton.value?.focus();
  }
}

onMounted(() => {
  if (!failure.value) void load();
});

onBeforeUnmount(() => controller?.abort());

function openInNewTab() {
  window.open(previewUrl.value, '_blank', 'noopener,noreferrer');
}
</script>

<template>
  <Modal
    size="lg"
    :height="failure ? undefined : '90vh'"
    :style="{
      '--modal-body-padding': pdfUrl ? '0' : undefined,
      '--modal-header-block-end': 'var(--primitives-space-16)',
    }"
    :accessible-label="`Voorvertoning ${name}`"
    @close="onClose"
  >
    <template #header>
      <PreviewHeader :name="name">
        <nldd-toolbar-item
          v-if="!failure"
          slot="end"
        >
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
        <nldd-toolbar-item
          v-if="pdfUrl"
          slot="end"
        >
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

    <div
      ref="stage"
      tabindex="-1"
      :class="$style.stage"
    >
      <div
        class="visually-hidden"
        role="status"
      >
        {{ pdfUrl && !failure ? 'Voorbeeld geladen.' : '' }}
      </div>
      <nldd-banner
        v-if="failure"
        variant="critical"
        text="Geen voorbeeld"
        :supporting-text="failure.message"
      >
        <nldd-button
          v-if="failure.retryable"
          ref="retryButton"
          slot="actions"
          appearance="primary"
          text="Opnieuw proberen"
          @click="retry"
        />
        <nldd-button
          slot="actions"
          appearance="neutral-tinted"
          start-icon="download"
          text="Download"
          :href="downloadUrl"
        />
      </nldd-banner>
      <PdfFrame
        v-else-if="pdfUrl"
        :src="pdfUrl"
        title="Voorvertoning"
      />
      <nldd-activity-indicator
        v-else
        show-text
        :text="slow ? 'Nog bezig. Grote bestanden duren langer.' : 'Voorbeeld maken...'"
      />
    </div>
  </Modal>
</template>

<style module>
/* Fills the modal body; outline off because focus only lands here from code. */
.stage {
  position: relative;
  height: 100%;
  outline: none;
}
</style>
