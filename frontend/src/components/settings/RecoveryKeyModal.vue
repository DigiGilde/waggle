<script setup lang="ts">
import { onMounted, ref } from 'vue';

const props = defineProps<{
  recoveryKey: string;
  onConfirmDownload: () => void;
  onCancel: () => void;
}>();

const confirmed = ref(false);
const copied = ref(false);
const dialogRef = ref<
  (HTMLElement & { show(): void; hide(): void; updateComplete?: Promise<unknown> }) | null
>(null);
const fallbackCopyRef = ref<HTMLTextAreaElement | null>(null);

// Lit elements set up their shadow DOM during their first update cycle
// after connectedCallback. Vue's onMounted fires synchronously after the
// host is connected but before that update completes, so the inner
// <dialog> may not yet exist. Await updateComplete (when available) so
// show() finds the dialog and actually calls .showModal() on it.
onMounted(async () => {
  const el = dialogRef.value;
  if (!el) return;
  if (el.updateComplete) await el.updateComplete;
  el.show();
});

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

  // Fallback: a hidden textarea inside the modal-dialog itself. Putting
  // the textarea on document.body fails when the dialog is open via
  // <dialog>.showModal(): the dialog is in the top-layer and elements
  // outside it cannot receive focus, so .select() + execCommand('copy')
  // silently does nothing. The textarea stays inside our modal slot.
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

function handleClose() {
  // Called when nldd-modal-dialog fires its 'close' event (Escape or backdrop)
  // OR when our X-button is clicked.
  props.onCancel();
}

function handleXClick() {
  dialogRef.value?.hide();
  handleClose();
}
</script>

<template>
  <nldd-modal-dialog
    ref="dialogRef"
    :class="$style.dialog"
    accessible-label="Herstelcode opslaan"
    @close="handleClose"
  >
    <div :class="$style.body">
      <div :class="$style.header">
        <h2 :class="$style.title">Hier is je herstelcode</h2>
        <button
          type="button"
          :class="$style.closeBtn"
          aria-label="Sluiten"
          @click="handleXClick"
        >
          <nldd-icon name="dismiss" size="20" aria-hidden="true" />
        </button>
      </div>

      <p :class="$style.supportingText">
        Bewaar deze code goed. Zonder de code kun je het bestand straks niet meer importeren.
      </p>

      <output :class="$style.keyBox" aria-label="Herstelcode, 44 karakters">
        {{ recoveryKey }}
      </output>

      <div :class="$style.copyRow">
        <nldd-button
          variant="neutral-tinted"
          start-icon="copy"
          :text="copied ? 'Gekopieerd' : 'Kopieer naar klembord'"
          @click="handleCopy"
        />
        <span role="status" aria-live="polite" :class="$style.copiedStatus">
          {{ copied ? 'Herstelcode gekopieerd' : '' }}
        </span>
      </div>

      <label :class="$style.checkboxRow">
        <input
          type="checkbox"
          :checked="confirmed"
          @change="(e: Event) => confirmed = (e.target as HTMLInputElement).checked"
        />
        <span>Ik heb de herstelcode opgeslagen</span>
      </label>
    </div>

    <textarea
      ref="fallbackCopyRef"
      :class="$style.fallbackCopy"
      readonly
      hidden
      aria-hidden="true"
      tabindex="-1"
    />

    <nldd-button
      slot="actions"
      variant="primary"
      text="Download bestand"
      :disabled="!confirmed"
      @click="handleDownload"
    />
  </nldd-modal-dialog>
</template>

<style module>
/* NLDD's overlay-corner-radius defaults to 0 (none); round our modal locally
 * so it matches the rest of the app's card/modal styling. */
.dialog {
  --semantics-overlays-corner-radius: var(--primitives-corner-radius-md);
}

/* NLDD's inline-dialog__content has only width:100% (no gap, no padding);
 * the body wrapper provides vertical rhythm between header / explanation /
 * key-box / copy-row / checkbox so they don't collapse against each other. */
.body {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-20);
  width: 100%;
  text-align: left;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--primitives-space-12);
}

.title {
  margin: 0;
  font-size: var(--primitives-font-size-200);
  font-weight: var(--primitives-font-weight-body-bold);
  color: var(--semantics-content-color);
  line-height: var(--primitives-line-height-tight);
  flex: 1;
  min-width: 0;
}

.closeBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: 0;
  padding: var(--primitives-space-4);
  border-radius: var(--primitives-corner-radius-xs);
  color: var(--semantics-content-secondary-color);
  cursor: pointer;
  flex-shrink: 0;
}
.closeBtn:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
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
  font-family: var(--font-mono);
  font-size: var(--primitives-font-size-80);
  line-height: var(--primitives-line-height-snug);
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

.checkboxRow {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  color: var(--semantics-content-color);
  cursor: pointer;
  padding: var(--primitives-space-8) 0;
  user-select: none;
}

.checkboxRow input[type="checkbox"] {
  width: 18px;
  height: 18px;
  margin: 0;
  cursor: pointer;
  flex-shrink: 0;
  accent-color: var(--semantics-links-color);
}

/* Hidden textarea kept inside the modal slot so document.execCommand('copy')
 * can target it while the modal is open in the top-layer (see handleCopy). */
.fallbackCopy {
  position: absolute;
  left: -9999px;
  width: 1px;
  height: 1px;
  opacity: 0;
}
</style>
