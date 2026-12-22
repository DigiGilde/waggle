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
const fieldRef = ref<HTMLElement | null>(null);

onMounted(() => {
  const existing = props.editor?.linkAtCaret();
  if (existing) {
    url.value = existing.href;
    isEditing.value = true;
  }
  fieldRef.value?.focus();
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
    <nldd-text-field
      ref="fieldRef"
      size="sm"
      :value="url"
      autocomplete="off"
      placeholder="bijv. rijksoverheid.nl of e-mailadres"
      accessible-label="Link-URL"
      @input="url = ($event as CustomEvent<{ value: string }>).detail.value"
      @keydown="onKeydown"
    />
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
  flex-wrap: wrap;
  align-items: center;
  gap: var(--primitives-space-4);
  padding: var(--primitives-space-4) var(--primitives-space-8);
}

.bar nldd-text-field {
  flex: 1 1 var(--primitives-area-240);
}

.bar nldd-button {
  flex-shrink: 0;
}
</style>
