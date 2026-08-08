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

const baseUrl = computed(
  () => `/api/mm/file/${props.fileId}?account_id=${props.accountId ?? ''}`,
);
const previewUrl = computed(() => `${baseUrl.value}&preview=html`);
const downloadUrl = computed(() => `${baseUrl.value}&disposition=attachment`);

function openInNewTab() {
  window.open(previewUrl.value, '_blank', 'noopener,noreferrer');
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
    accessible-label="HTML-voorvertoning"
    width="min(1200px, 95vw)"
    height="90vh"
    @close="onClose"
  >
    <div :class="$style.header">
      <span :class="$style.filename">{{ filename || 'bijlage.html' }}</span>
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

    <div :class="$style.frameWrap">
      <!-- sandbox WITHOUT allow-same-origin: opaque origin, no session access -->
      <iframe
        :src="previewUrl"
        sandbox="allow-scripts"
        :class="$style.frame"
        title="HTML-voorvertoning"
      />
    </div>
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
