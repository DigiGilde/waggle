<!--
  Inline link editor for the composer. Opened by the toolbar link button or
  Ctrl/Cmd+K. Reads any link under the selection to prefill/edit, applies a link
  to the selection on confirm, or inserts the URL as its own link text when
  nothing is selected.

  There is no "open" button: the editor itself renders one next to a link the
  caret is in (`a.cm-link-badge`, target=_blank rel=noopener), with a label that
  names the destination.
-->
<script setup lang="ts">
import { onMounted, ref } from 'vue';

import type { WaggleTextEditor } from './nldd/WaggleTextEditor';

const props = defineProps<{ editor: WaggleTextEditor | null }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const url = ref('');
const isEditing = ref(false);
const inputRef = ref<HTMLInputElement | null>(null);

onMounted(() => {
  const existing = props.editor?.linkAtCaret();
  if (existing) {
    url.value = existing.href;
    isEditing.value = true;
  }
  inputRef.value?.focus();
});

/**
 * The editor decides between the four cases (retarget a link, wrap a selection,
 * link the word at the caret, insert empty brackets); an empty value removes an
 * existing link. See nldd/linkCommands.ts.
 */
function apply(): void {
  props.editor?.applyLink(url.value);
  emit('close');
}

function remove(): void {
  props.editor?.removeLink();
  emit('close');
}

/** On the bar, not the field: from the buttons Escape closed the whole card. */
function onEscape(e: KeyboardEvent): void {
  e.preventDefault();
  e.stopPropagation();
  emit('close');
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Enter') return;
  // Only from the field: on a button Enter belongs to that button.
  e.preventDefault();
  e.stopPropagation();
  apply();
}
</script>

<template>
  <div
    :class="$style.bar"
    role="group"
    aria-label="Link toevoegen"
    @keydown.escape="onEscape"
  >
    <!-- type=text (not url) so a bare domain or e-mail submits; the scheme is
         added by normalizeLinkHref. autocomplete=off keeps browser autofill
         away. -->
    <input
      ref="inputRef"
      v-model="url"
      type="text"
      autocomplete="off"
      :class="$style.input"
      placeholder="bijv. rijksoverheid.nl of e-mailadres"
      aria-label="Link-URL"
      @keydown="onKeydown"
    >
    <nldd-button
      :text="isEditing ? 'Opslaan' : 'Toevoegen'"
      appearance="primary"
      size="sm"
      data-testid="linkbar-apply"
      @click="apply"
    />
    <nldd-button
      v-if="isEditing"
      text="Verwijderen"
      appearance="critical-tinted"
      size="sm"
      data-testid="linkbar-remove"
      @click="remove"
    />
    <nldd-button
      :text="isEditing ? 'Niet wijzigen' : 'Niet toevoegen'"
      appearance="secondary"
      size="sm"
      data-testid="linkbar-cancel"
      @click="emit('close')"
    />
  </div>
</template>

<style module>
.bar {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-4);
  padding: var(--primitives-space-4) var(--primitives-space-8);
}

/* Chrome copied from nldd-text-field; the input stays native so it can be
   focused and read directly.

   `.bar .input`, not `.input`: base.css styles every native `input[type=text]`
   and that selector (0,1,1) outranks a bare class (0,1,0), which is why the
   padding declared here used to be dropped on the floor.

   The height token is the one `nldd-button size="sm"` uses, so the two match by
   construction. `height`, not `min-height`, and no block padding: the border
   token is 2px, so line-height plus the sm block padding plus the border comes
   to 34 and would push past the 32px floor. */
.bar .input {
  flex: 1;
  min-width: 0;
  box-sizing: border-box;
  height: var(--semantics-controls-sm-min-size);
  font: var(--primitives-font-body-sm-regular-flat);
  color: var(--semantics-content-color);
  background: var(--semantics-surfaces-base-background-color);
  border: var(--semantics-input-fields-border);
  border-radius: var(--semantics-controls-sm-corner-radius);
  padding: 0 var(--semantics-controls-sm-inline-padding);
  outline: none;
}

.bar .input:focus-visible {
  outline: var(--semantics-focus-ring-outline);
  outline-offset: var(--semantics-focus-ring-outline-offset);
}

.bar nldd-button {
  flex-shrink: 0;
}
</style>
