<script setup lang="ts">
import { ref } from 'vue';

import Modal from '../Modal.vue';

const props = defineProps<{
  recoveryKey: string;
  onConfirmDownload: () => void;
  onCancel: () => void;
}>();

const confirmed = ref(false);
const copied = ref(false);
const fallbackCopyRef = ref<HTMLTextAreaElement | null>(null);

async function handleCopy() {
  // Try the modern API first. It throws on non-secure contexts (plain-HTTP
  // hostnames other than localhost), so we catch and fall back to the
  // legacy textarea+execCommand path - which works in any context.
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(props.recoveryKey);
      copied.value = true;
      confirmed.value = true;
      return;
    } catch {
      // fall through to legacy path
    }
  }

  // Fallback: a hidden textarea kept inside the modal so it is focusable within
  // the focus trap while the dialog is open; document.execCommand('copy') then
  // targets its selection.
  const ta = fallbackCopyRef.value;
  if (!ta) return;
  ta.value = props.recoveryKey;
  ta.removeAttribute('hidden');
  ta.focus();
  ta.select();
  let ok: boolean;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.setAttribute('hidden', '');
  if (ok) {
    copied.value = true;
    confirmed.value = true;
  }
}

function handleDownload() {
  if (!confirmed.value) return;
  props.onConfirmDownload();
}
</script>

<template>
  <Modal
    title="Hier is je herstelcode"
    :title-size="5"
    labelledby="recovery-title"
    size="sm"
    @close="onCancel"
  >
    <div :class="$style.stack">
      <p :class="$style.supportingText">
        Bewaar deze code goed. Zonder de code kun je het bestand straks niet meer importeren.
      </p>

      <output
        :class="$style.keyBox"
        aria-label="Herstelcode, 44 karakters"
      >
        {{ recoveryKey }}
      </output>

      <div :class="$style.copyRow">
        <nldd-button
          appearance="neutral-tinted"
          start-icon="copy"
          :text="copied ? 'Gekopieerd' : 'Kopieer naar klembord'"
          @click="handleCopy"
        />
        <span
          role="status"
          aria-live="polite"
          :class="$style.copiedStatus"
        >
          {{ copied ? 'Herstelcode gekopieerd' : '' }}
        </span>
      </div>

      <nldd-checkbox-field
        label="Ik heb de herstelcode opgeslagen"
        :checked="confirmed"
        @change="(e: Event) => (confirmed = (e as CustomEvent<{ checked: boolean }>).detail?.checked ?? (e.target as HTMLInputElement).checked)"
      />

      <textarea
        ref="fallbackCopyRef"
        :class="$style.fallbackCopy"
        readonly
        hidden
        aria-hidden="true"
        tabindex="-1"
      />
    </div>

    <template #actions>
      <nldd-button
        appearance="primary"
        text="Download bestand"
        :disabled="!confirmed"
        @click="handleDownload"
      />
    </template>
  </Modal>
</template>

<style module>
.stack {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-20);
}

.supportingText {
  margin: 0;
  color: var(--semantics-content-secondary-color);
  line-height: var(--primitives-line-height-snug);
}

.keyBox {
  background: var(--semantics-surfaces-tinted-background-color);
  border: 1px solid var(--semantics-dividers-color);
  color: var(--semantics-content-color);
  padding: var(--primitives-space-16);
  font: var(--primitives-font-monospace-sm-regular-snug);
  word-break: break-all;
  border-radius: var(--primitives-corner-radius-sm);
  display: block;
  user-select: all;
}

.copyRow {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-12);
  flex-wrap: wrap;
}

.copiedStatus {
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
  min-height: 1em;
}

/* Hidden textarea kept inside the modal so document.execCommand('copy') can
 * target it while the dialog is open (see handleCopy). */
.fallbackCopy {
  position: absolute;
  left: -9999px;
  width: 1px;
  height: 1px;
  opacity: 0;
}
</style>
