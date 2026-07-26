<!--
  In-page PDF preview. PDFs are inline-safe (the backend serves them with
  Content-Disposition: inline) and the browser renders them in its own
  sandboxed PDF viewer, so no risk warning is needed - unlike HTML.
-->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';

import { useScrollLock } from '../../composables/useScrollLock';
import { useFocusTrap } from '../../composables/useFocusTrap';

const props = defineProps<{
  fileId: string;
  accountId?: string | null;
  filename?: string;
  onClose: () => void;
}>();

const containerRef = ref<HTMLElement | null>(null);

// The trailing filename segment is what the browser's built-in PDF viewer
// shows as its title (it ignores Content-Disposition there).
const namePart = computed(() => encodeURIComponent(props.filename || 'bijlage.pdf'));
const inlineUrl = computed(
  () => `/api/mm/file/${props.fileId}/${namePart.value}?account_id=${props.accountId ?? ''}`,
);
const downloadUrl = computed(() => `${inlineUrl.value}&disposition=attachment`);

function openInNewTab() {
  window.open(inlineUrl.value, '_blank', 'noopener,noreferrer');
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  e.stopImmediatePropagation();
  e.preventDefault();
  props.onClose();
}

useScrollLock();
useFocusTrap(containerRef);

onMounted(() => document.addEventListener('keydown', onKey, true));
onUnmounted(() => document.removeEventListener('keydown', onKey, true));
</script>

<template>
  <div
    :class="$style.overlay"
    @click="onClose"
  >
    <div
      ref="containerRef"
      tabindex="-1"
      :class="$style.dialog"
      role="dialog"
      aria-modal="true"
      aria-label="PDF-voorvertoning"
      @click.stop
    >
      <div :class="$style.header">
        <span :class="$style.filename">{{ filename || 'bijlage.pdf' }}</span>
        <div :class="$style.actions">
          <a
            :href="downloadUrl"
            download
            :class="$style.barBtn"
            title="Downloaden"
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
            title="Open in een nieuw tabblad"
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
            title="Sluiten"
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
    </div>
  </div>
</template>

<style module>
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.85);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--primitives-space-16);
  z-index: 200;
  animation: fadeIn 0.12s ease-out;
}
@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.dialog {
  background: var(--semantics-surfaces-base-background-color, white);
  color: var(--semantics-content-color);
  border-radius: var(--primitives-corner-radius-md, var(--primitives-corner-radius-xs));
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
  width: min(1200px, 95vw);
  height: 90vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.dialog:focus-visible { outline: none; box-shadow: none; }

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
  cursor: pointer;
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
  cursor: pointer;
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
