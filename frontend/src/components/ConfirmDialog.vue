<!--
  A message dialog: a question, a sentence or two, and buttons. That is what
  nldd-modal-dialog is for - it renders an nldd-inline-dialog inside a native
  <dialog> - so this adds nothing to its surface. Put the buttons in the
  default slot with slot="actions", as NLDD expects.

  For a dialog that carries a form, use Modal.vue instead: inline-dialog's
  text/supporting-text shape does not hold fields, and nldd-window is the
  primitive for arbitrary content.

  What this wrapper does add is the two things NLDD cannot know about:

  - It registers with the overlay stack. nldd-modal-dialog keeps its <dialog>
    in its shadow root, and isOverlayOpen() looks for `dialog[open]` with
    document.querySelector, which does not cross a shadow boundary. Without
    this the single-key shortcuts (c, /, ?) stayed live behind an open dialog.
  - It locks page scroll. showModal() does not.
-->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

import { useScrollLock } from '../composables/useScrollLock';
import { popOverlayHost, pushOverlayHost } from '../stores/overlayHost';

defineProps<{ accessibleLabel: string }>();
const emit = defineEmits<{ close: [] }>();

type DialogEl = HTMLElement & {
  show?: () => void;
  hide?: () => void;
  updateComplete?: Promise<unknown>;
};

const dialogRef = ref<DialogEl | null>(null);
useScrollLock();

let unmounting = false;

onMounted(async () => {
  const el = dialogRef.value;
  if (!el) return;
  pushOverlayHost(el);
  // Lit renders its shadow DOM in a microtask, and show() looks the <dialog>
  // up there - without this the first show() finds nothing and silently no-ops.
  if (el.updateComplete) await el.updateComplete;
  if (!unmounting) el.show?.();
});

onBeforeUnmount(() => {
  unmounting = true;
  const el = dialogRef.value;
  if (!el) return;
  popOverlayHost(el);
  el.hide?.();
});

function onDialogClose(e: Event) {
  if (unmounting || e.target !== dialogRef.value) return;
  emit('close');
}
</script>

<template>
  <nldd-modal-dialog
    ref="dialogRef"
    :accessible-label="accessibleLabel"
    @close="onDialogClose"
  >
    <slot />
  </nldd-modal-dialog>
</template>
