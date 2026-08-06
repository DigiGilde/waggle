<!--
  Inline link editor for the composer. Opened by the toolbar link button or
  Ctrl/Cmd+K. Reads any link under the selection to prefill/edit, applies a link
  to the selection on confirm, or inserts the URL as its own link text when
  nothing is selected. Replaces a window.prompt with an in-place URL field.
-->
<script setup lang="ts">
import type { Editor } from '@tiptap/core';
import { onMounted, ref, toRaw } from 'vue';

import { normalizeLinkHref, wordRangeAt } from './composerCommands';
import { openUrlInNewTab } from './extensions/markdownLink';

const props = defineProps<{ editor: Editor | null }>();
const emit = defineEmits<{ (e: 'close'): void }>();

function raw(): Editor | null {
  return props.editor ? toRaw(props.editor) : null;
}

const url = ref('');
const isEditing = ref(false);
const inputRef = ref<HTMLInputElement | null>(null);

onMounted(() => {
  const editor = raw();
  if (editor) {
    const href = editor.getAttributes('link').href as string | undefined;
    if (href) {
      url.value = href;
      isEditing.value = true;
    }
  }
  inputRef.value?.focus();
});

function apply(): void {
  const editor = raw();
  if (!editor) {
    emit('close');
    return;
  }
  const text = url.value.trim();
  const href = normalizeLinkHref(text);
  if (!href) {
    // Cleared the field: drop an existing link, otherwise just close.
    if (isEditing.value) editor.chain().focus().extendMarkRange('link').unsetLink().run();
    emit('close');
    return;
  }
  if (editor.state.selection.empty && !editor.isActive('link')) {
    const word = wordRangeAt(editor.state);
    if (word) {
      // Cursor inside a word -> link that whole word.
      editor.chain().focus().setTextSelection(word).setLink({ href }).run();
    } else {
      // Cursor in empty space -> insert the typed value as the visible, linked
      // text (setLink on an empty selection only sets a stored mark).
      editor
        .chain()
        .focus()
        .insertContent({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] })
        .run();
    }
  } else {
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
  }
  emit('close');
}

function remove(): void {
  raw()?.chain().focus().extendMarkRange('link').unsetLink().run();
  emit('close');
}

// Open the current URL (http(s) in a new tab, mailto via the OS handler).
function openLink(): void {
  const href = normalizeLinkHref(url.value);
  if (/^https?:\/\//i.test(href)) {
    openUrlInNewTab(href);
  } else if (/^mailto:/i.test(href)) {
    window.open(href, '_blank', 'noopener,noreferrer');
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    // Stop the modal from also catching Escape and closing the whole card.
    e.preventDefault();
    e.stopPropagation();
    emit('close');
  } else if (e.key === 'Enter') {
    e.preventDefault();
    e.stopPropagation();
    apply();
  }
}
</script>

<template>
  <div
    :class="$style.bar"
    role="group"
    aria-label="Link toevoegen"
  >
    <!-- type=text (not url) so a bare domain or e-mail submits; the scheme is
         added by normalizeLinkHref. -->
    <!-- type=text (not url) so a bare domain or e-mail submits; the scheme is
         added by normalizeLinkHref. autocomplete=off keeps the browser's own
         autofill away (password-manager popups need per-manager attrs, left out
         on purpose). -->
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
      variant="primary"
      size="sm"
      data-testid="linkbar-apply"
      @click="apply"
    />
    <nldd-button
      v-if="isEditing"
      text="Openen"
      variant="secondary"
      size="sm"
      data-testid="linkbar-open"
      @click="openLink"
    />
    <nldd-button
      v-if="isEditing"
      text="Verwijderen"
      variant="critical-tinted"
      size="sm"
      data-testid="linkbar-remove"
      @click="remove"
    />
    <nldd-button
      text="Annuleren"
      variant="secondary"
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

/* Chrome copied from nldd-text-field, since the input itself stays native:
   it is wired to Tiptap through a raw editor reference. Border, radius and
   focus ring come from the same tokens the component uses, so it does not read
   as a stranger next to the nldd-buttons beside it. */
.input {
  flex: 1;
  min-width: 0;
  font-family: inherit;
  font-size: var(--primitives-font-size-90);
  color: var(--semantics-content-color);
  background: var(--semantics-surfaces-base-background-color);
  border: var(--semantics-input-fields-border);
  border-radius: var(--semantics-controls-sm-corner-radius);
  padding: 0.25rem 0.5rem;
  outline: none;
}

.input:focus-visible {
  outline: var(--semantics-focus-ring-outline);
  outline-offset: var(--semantics-focus-ring-outline-offset);
}

.bar nldd-button {
  flex-shrink: 0;
}
</style>
