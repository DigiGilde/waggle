<!--
  HTML-attachment preview.

  Security model (see docs/superpowers/specs/2026-07-08-file-previews-design.md):
  - The default view IS the safe preview: an <iframe sandbox="allow-scripts">
    WITHOUT allow-same-origin -> opaque origin, no access to cookies/API/
    localStorage. The backend (?preview=html) also sets a strict CSP (sandbox +
    no network), so a self-contained report renders but cannot exfiltrate.
  - "Open in nieuw tabblad" is the only unsafe path (same-origin), so THAT is
    what triggers a risk warning, every time.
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

const confirmNewTab = ref(false);
const containerRef = ref<HTMLElement | null>(null);

const baseUrl = computed(
  () => `/api/mm/file/${props.fileId}?account_id=${props.accountId ?? ''}`,
);
const previewUrl = computed(() => `${baseUrl.value}&preview=html`);
const downloadUrl = computed(() => `${baseUrl.value}&disposition=attachment`);

function openInNewTab() {
  window.open(baseUrl.value, '_blank', 'noopener,noreferrer');
  confirmNewTab.value = false;
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  e.stopImmediatePropagation();
  e.preventDefault();
  // Escape backs out of the warning first, then closes the preview.
  if (confirmNewTab.value) confirmNewTab.value = false;
  else props.onClose();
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
              size="sm"
              aria-hidden="true"
            />
            <span>Download</span>
          </a>
          <button
            type="button"
            :class="$style.barBtn"
            title="Open in een nieuw tabblad (buiten de sandbox)"
            @click="confirmNewTab = true"
          >
            <nldd-icon
              name="external-link"
              size="sm"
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
              size="md"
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

        <div
          v-if="confirmNewTab"
          :class="$style.confirmOverlay"
          @click.self="confirmNewTab = false"
        >
          <div
            :class="$style.confirm"
            role="alertdialog"
            aria-label="Buiten sandbox openen"
          >
            <div :class="$style.confirmHead">
              <nldd-icon
                name="warning"
                size="lg"
                aria-hidden="true"
              />
              <nldd-title size="5">
                <h2>Buiten de beveiligde sandbox openen?</h2>
              </nldd-title>
            </div>
            <p>
              In een nieuw tabblad draait dit HTML-bestand <strong>met je
                Waggle-sessie</strong>, zonder de sandbox. Een kwaadaardig rapport
              zou dan je sessie kunnen misbruiken of gegevens naar buiten sturen.
            </p>
            <p :class="$style.confirmHint">
              De preview is veilig (afgeschermde sandbox). Open alleen in een
              nieuw tabblad als je de bron vertrouwt.
            </p>
            <div :class="$style.confirmActions">
              <nldd-button
                variant="critical-tinted"
                text="Toch openen in nieuw tabblad"
                @click="openInNewTab"
              />
              <nldd-button
                variant="neutral-transparent"
                text="Annuleren"
                @click="confirmNewTab = false"
              />
            </div>
          </div>
        </div>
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
  padding: var(--space-4);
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
  border-radius: var(--primitives-corner-radius-md, var(--radius-sm));
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
  width: min(1200px, 95vw);
  height: 90vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.dialog:focus-visible { outline: none; }

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--semantics-dividers-color);
  flex: 0 0 auto;
}
.filename {
  font-weight: var(--font-weight-semibold);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.actions {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  flex: 0 0 auto;
}

.iconBtn {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-sm);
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
  border-radius: var(--radius-sm);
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

.confirmOverlay {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-4);
}
.confirm {
  background: var(--semantics-surfaces-base-background-color, white);
  color: var(--semantics-content-color);
  border-radius: var(--primitives-corner-radius-md, var(--radius-sm));
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.4);
  max-width: 460px;
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.confirm p { margin: 0; color: var(--semantics-content-color); }
.confirmHead {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--semantics-buttons-critical-tinted-content-color, #b3261e);
}
.confirmHint { color: var(--semantics-content-secondary-color); }
.confirmActions {
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
  margin-top: var(--space-1);
}
</style>
