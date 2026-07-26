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

const baseUrl = computed(
  () => `/api/mm/file/${props.fileId}?account_id=${props.accountId ?? ''}`,
);
const previewUrl = computed(() => `${baseUrl.value}&preview=html`);
const downloadUrl = computed(() => `${baseUrl.value}&disposition=attachment`);

function openInNewTab() {
  window.open(previewUrl.value, '_blank', 'noopener,noreferrer');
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
      aria-label="HTML-voorvertoning"
      @click.stop
    >
      <div :class="$style.header">
        <span :class="$style.filename">{{ filename || 'bijlage.html' }}</span>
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

      <div :class="$style.frameWrap">
        <!-- sandbox WITHOUT allow-same-origin: opaque origin, no session access -->
        <iframe
          :src="previewUrl"
          sandbox="allow-scripts"
          :class="$style.frame"
          title="HTML-voorvertoning"
        />
      </div>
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

.frameWrap {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
}
.frame {
  border: 0;
  width: 100%;
  height: 100%;
  background: white;
}
</style>
