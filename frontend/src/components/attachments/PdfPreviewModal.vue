<!--
  In-page PDF preview. PDFs are inline-safe (the backend serves them with
  Content-Disposition: inline) and the browser renders them in its own
  sandboxed PDF viewer, so no risk warning is needed - unlike HTML.
-->
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';

import { useScrollLock } from '../../composables/useScrollLock';

const props = defineProps<{
  fileId: string;
  accountId?: string | null;
  filename?: string;
  onClose: () => void;
}>();

type WindowEl = HTMLElement & { show?: () => void; updateComplete?: Promise<unknown> };
const windowRef = ref<WindowEl | null>(null);

// The trailing filename segment is what the browser's built-in PDF viewer
// shows as its title (it ignores Content-Disposition there). Accepted
// trade-off: the name lands in access logs (see security.md).
const namePart = computed(() => encodeURIComponent(props.filename || 'bijlage.pdf'));
const inlineUrl = computed(
  () => `/api/mm/file/${props.fileId}/${namePart.value}?account_id=${props.accountId ?? ''}`,
);
const downloadUrl = computed(() => `${inlineUrl.value}&disposition=attachment`);

function openInNewTab() {
  window.open(inlineUrl.value, '_blank', 'noopener,noreferrer');
}

useScrollLock();

// Escape needs no handler of its own: this dialog opens on top of the card
// modal's, and the browser closes only the topmost one.
onMounted(async () => {
  const el = windowRef.value;
  if (!el) return;
  await el.updateComplete;
  el.show?.();
});
</script>

<template>
  <nldd-window
    ref="windowRef"
    accessible-label="PDF-voorvertoning"
    width="min(1200px, 95vw)"
    height="90vh"
    @close="onClose"
  >
    <div :class="$style.header">
      <span :class="$style.filename">{{ filename || 'bijlage.pdf' }}</span>
      <div :class="$style.actions">
        <a
          :href="downloadUrl"
          download
          :class="$style.barBtn"
        >
          <nldd-icon
            name="download"
            size="16"
            aria-hidden="true"
          />
          <span>Download</span>
        </a>
        <button
          type="button"
          :class="$style.barBtn"
          @click="openInNewTab"
        >
          <nldd-icon
            name="external-link"
            size="16"
            aria-hidden="true"
          />
          <span>Nieuw tabblad</span>
        </button>
        <button
          type="button"
          :class="$style.iconBtn"
          aria-label="Sluiten"
          @click="onClose"
        >
          <nldd-icon
            name="dismiss"
            size="16"
          />
        </button>
      </div>
    </div>

    <iframe
      :src="inlineUrl"
      :class="$style.frame"
      title="PDF-voorvertoning"
    />
  </nldd-window>
</template>

<style module>
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  border-bottom: 1px solid var(--semantics-dividers-color);
  flex: 0 0 auto;
}
.filename {
  font-weight: var(--primitives-font-weight-body-bold);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.actions {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-4);
  flex: 0 0 auto;
}

.iconBtn {
  width: 36px;
  height: 36px;
  border-radius: var(--primitives-corner-radius-xs);
  border: none;
  background: transparent;
  color: var(--semantics-content-secondary-color);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.barBtn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 12px;
  border-radius: var(--primitives-corner-radius-xs);
  border: none;
  background: transparent;
  color: var(--semantics-content-secondary-color);
  font: inherit;
  text-decoration: none;
}
.iconBtn:hover,
.barBtn:hover {
  background: var(--semantics-surfaces-tinted-background-color);
  color: var(--semantics-content-color);
}

.frame {
  border: 0;
  width: 100%;
  flex: 1 1 auto;
  min-height: 0;
  background: var(--semantics-surfaces-tinted-background-color);
}
</style>
