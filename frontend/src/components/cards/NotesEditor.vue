<!--
  Notes editor: a debounced tiptap markdown editor for card notes.
  Saves 500 ms after the last keystroke. Shows an error alert when the
  last auto-save failed. Has a formatting toolbar incl. a takenlijst (task-list)
  toggle, but no insert group (link/bijlage/emoji are composer-only).
-->
<script setup lang="ts">
import { EditorContent, useEditor, type Editor as VueEditor } from '@tiptap/vue-3';
import { onUnmounted, ref, watch } from 'vue';

import { buildExtensions } from '../composer/tiptap-extensions';
import FormatToolbar from '../composer/FormatToolbar.vue';

const props = defineProps<{
  value: string;
  onSave: (markdown: string) => void;
  /** Error message from the last failed save. null/undefined = no problem. */
  error?: string | null;
}>();

const DEBOUNCE_MS = 500;

const pendingSave = ref<ReturnType<typeof setTimeout> | null>(null);
const lastEmitted = ref<string>(props.value);

function getMarkdown(editor: ReturnType<typeof useEditor>['value']): string {
  if (!editor) return '';
  return (editor.storage as unknown as { markdown: { getMarkdown: () => string } })
    .markdown.getMarkdown();
}

const editor = useEditor({
  // Disable runtime <style data-tiptap-style> injection - it violates strict
  // CSP (`style-src 'self'`). ProseMirror defaults are shipped statically
  // via src/styles/prosemirror.css instead.
  injectCSS: false,
  extensions: buildExtensions({
    placeholder: "Eigen notities, todo's, context…",
    breaks: false,
    tasks: true,
    underline: true,
    highlight: true,
  }),
  content: props.value,
  onCreate: ({ editor: e }) => {
    const md = getMarkdown(e as unknown as VueEditor);
    lastEmitted.value = md;
    props.onSave(md);
  },
  onUpdate: ({ editor: e }) => {
    const md = getMarkdown(e as unknown as VueEditor);
    if (md === lastEmitted.value) return;
    lastEmitted.value = md;
    if (pendingSave.value !== null) clearTimeout(pendingSave.value);
    pendingSave.value = setTimeout(() => {
      props.onSave(md);
    }, DEBOUNCE_MS);
  },
});

// Sync external value changes into the editor (when parent reloads data).
watch(
  () => props.value,
  (next) => {
    if (!editor.value) return;
    if (next === lastEmitted.value) return;
    lastEmitted.value = next;
    editor.value.commands.setContent(next, false as never);
  },
);

onUnmounted(() => {
  if (pendingSave.value !== null) clearTimeout(pendingSave.value);
  editor.value?.destroy();
});
</script>

<template>
  <div :class="$style.wrapper">
    <EditorContent :editor="editor" />
    <div :class="$style.toolbarRow">
      <FormatToolbar
        :editor="editor ?? null"
        :show-insert="false"
        :show-todo="true"
        :show-underline="true"
        :show-highlight="true"
      />
    </div>
    <div v-if="error" :class="$style.error" role="alert">
      Opslaan mislukt: {{ error }}
    </div>
  </div>
</template>

<style module>
.toolbarRow {
  /* Query container for the toolbar's responsive overflow (FormatToolbar). */
  container: composer / inline-size;
  padding-top: var(--space-1);
}

.wrapper {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  position: relative;
  min-height: 140px;
  cursor: text;
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-md);
  background: var(--semantics-surfaces-base-background-color);
  /* Match ReplyComposer.wrapper outer padding so text alignment is identical
     across both Tiptap editors. ReplyComposer adds 8px outer + 12px inner
     (.md-prose) for total 20px text-from-border; we mirror that. */
  padding: var(--space-2);
  transition: border-color var(--transition-fast), box-shadow var(--transition-fast);
}

.wrapper:focus-within {
  border-color: var(--semantics-links-color);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--semantics-links-color) 20%, transparent);
}

.wrapper :global(.ProseMirror) {
  min-height: 120px;
  outline: none;
  font-family: inherit;
  font-size: var(--text-base);
  line-height: 1.45;
  color: var(--semantics-content-color);
  /* Match MarkdownEditor (.md-prose) inner padding so the first character
     and first line align across both editors. */
  padding: 0.5rem 0.75rem;
}

.wrapper :global(.ProseMirror p) {
  margin: 0.25rem 0;
}

.wrapper :global(.ProseMirror blockquote) {
  border-left: 2px solid var(--semantics-dividers-color);
  padding-left: var(--space-2);
  color: var(--semantics-content-secondary-color);
  margin: 0.25rem 0;
}

/* Restore list indentation - the global reset (`* { padding: 0 }` in
   reset.css) wipes the browser default, so without this rule bullets and
   numbers render outside the editor's content area. */
.wrapper :global(.ProseMirror ul),
.wrapper :global(.ProseMirror ol) {
  margin: 0.25rem 0;
  padding-left: 1.5rem;
}
.wrapper :global(.ProseMirror li > p) {
  margin: 0;
}

.wrapper :global(.ProseMirror):focus,
.wrapper :global(.ProseMirror):focus-visible {
  outline: none;
  box-shadow: none;
}

.wrapper :global(.ProseMirror p.is-editor-empty:first-child::before) {
  color: var(--semantics-content-secondary-color);
  content: attr(data-placeholder);
  float: left;
  height: 0;
  pointer-events: none;
}

.wrapper :global(ul[data-type="taskList"]) {
  list-style: none;
  padding-left: 0;
  margin: 0 0 var(--space-2) 0;
}
.wrapper :global(ul[data-type="taskList"] li) {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  margin: 0 0 var(--space-1) 0;
}
.wrapper :global(ul[data-type="taskList"] li > label) {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  margin-top: 3px;
}
.wrapper :global(ul[data-type="taskList"] li > label > input[type="checkbox"]) {
  width: 16px;
  height: 16px;
  accent-color: var(--semantics-links-color);
  cursor: pointer;
}
.wrapper :global(ul[data-type="taskList"] li > div) {
  flex: 1;
  min-width: 0;
}
.wrapper :global(ul[data-type="taskList"] li > div > p) {
  margin: 0;
}
.wrapper :global(ul[data-type="taskList"] li[data-checked="true"] > div) {
  color: var(--semantics-content-secondary-color);
  text-decoration: line-through;
}

.error {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  bottom: var(--space-2);
  font-size: var(--text-xs);
  color: var(--color-danger-fg);
  background: var(--semantics-content-error-color);
  padding: 1px 8px;
  border-radius: var(--radius-sm);
  font-weight: var(--font-weight-medium);
  max-width: calc(100% - var(--space-4) * 2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
