<!--
  Markdown editor built on Tiptap. Serialises to/from tiptap-markdown format.
  Fires onChange once on mount with the normalised form of value (tiptap-markdown
  may reformat hard breaks, escape special chars, etc.), then on every subsequent
  user edit.
-->
<script setup lang="ts">
import type { Editor, Extensions } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/vue-3';
import { onUnmounted, ref, watch } from 'vue';

import { buildExtensions } from './tiptap-extensions';

export interface MarkdownEditorProps {
  value: string;
  /**
   * Called with the tiptap-markdown serialised content. Fires once on mount
   * with the normalised form of `value` (tiptap-markdown may reformat hard
   * breaks, escape special chars, etc.), then on every subsequent user edit.
   * Callers that persist to storage should de-dupe by comparing against
   * current state to avoid redundant writes for identity round-trips.
   */
  onChange: (markdown: string) => void;
  placeholder?: string;
  autofocus?: boolean;
  readOnly?: boolean;
  onKeyDown?: (e: KeyboardEvent) => void;
  /** Treat single newlines in source markdown as hard breaks on parse (MM
   * dialect, matches markdown-it's `breaks` option). Default true. */
  breaks?: boolean;
  /**
   * Interactive checkbox task-lists (`- [ ]` / `- [x]`). Default true. Set to
   * `false` for MM-bound composers -- MM does not support interactive task
   * items in posts.
   */
  tasks?: boolean;
  /** Optional extra Tiptap extensions, nodes or marks (e.g. mention autocomplete). */
  extraExtensions?: Extensions;
  /**
   * Called once when the editor is ready, receiving the Tiptap Editor instance.
   * Useful in tests to drive content changes via editor.commands without
   * touching the DOM directly.
   */
  onReady?: (editor: Editor) => void;
}

const props = withDefaults(defineProps<MarkdownEditorProps>(), {
  breaks: true,
  tasks: true,
  extraExtensions: () => [],
});

function getMarkdownFromEditor(editor: Editor): string {
  return (editor.storage as unknown as { markdown: { getMarkdown: () => string } })
    .markdown.getMarkdown();
}

const lastEmitted = ref(props.value);

const editor = useEditor({
  // Disable runtime <style data-tiptap-style> injection - it violates strict
  // CSP (`style-src 'self'`). ProseMirror defaults are shipped statically
  // via src/styles/prosemirror.css instead.
  injectCSS: false,
  extensions: [...buildExtensions({
    placeholder: props.placeholder,
    breaks: props.breaks,
    tasks: props.tasks,
  }), ...props.extraExtensions],
  content: props.value,
  editable: !props.readOnly,
  autofocus: props.autofocus ?? false,
  editorProps: {
    attributes: { class: 'md-prose' },
    handleKeyDown: props.onKeyDown
      ? (_view, event) => {
          props.onKeyDown!(event);
          return false; // let Tiptap still handle the key
        }
      : undefined,
  },
  onCreate: ({ editor: e }) => {
    const md = getMarkdownFromEditor(e);
    lastEmitted.value = md;
    props.onChange(md);
    props.onReady?.(e);
  },
  onUpdate: ({ editor: e }) => {
    const md = getMarkdownFromEditor(e);
    if (md === lastEmitted.value) return;
    lastEmitted.value = md;
    props.onChange(md);
  },
});

// Sync external value changes into the editor (when parent reloads data).
watch(
  () => props.value,
  (next) => {
    if (!editor.value) return;
    if (next === lastEmitted.value) return;
    lastEmitted.value = next;
    editor.value.commands.setContent(next, { emitUpdate: false });
  },
);

// Sync readOnly prop changes.
watch(
  () => props.readOnly,
  (ro) => {
    editor.value?.setEditable(!ro);
  },
);

onUnmounted(() => {
  editor.value?.destroy();
});
</script>

<template>
  <EditorContent :editor="editor" :class="$style.editor" />
</template>

<style module>
.editor {
  display: block;
  width: 100%;
}

/* The .md-prose class is applied via editorProps.attributes in the script above. */
:global(.md-prose) {
  min-height: 2.5rem;
  padding: 0.5rem 0.5rem;
  font-family: inherit;
  font-size: var(--text-base);
  line-height: 1.45;
  color: var(--semantics-content-color);
  caret-color: var(--semantics-content-color);
  outline: none;
}

:global(.md-prose p) {
  margin: 0.25rem 0;
}

/* Balanced heading scale: H1 stays modest (not the browser's ~2em), and H5/H6
   never drop below body size - they read as headings via weight/colour instead. */
:global(.md-prose h1),
:global(.md-prose h2),
:global(.md-prose h3),
:global(.md-prose h4),
:global(.md-prose h5),
:global(.md-prose h6) {
  font-weight: var(--font-weight-bold, 700);
  line-height: 1.25;
  margin: 0.5rem 0 0.25rem;
}
:global(.md-prose h1) { font-size: 1.5rem; }
:global(.md-prose h2) { font-size: 1.3rem; }
:global(.md-prose h3) { font-size: 1.15rem; }
:global(.md-prose h4) { font-size: 1.05rem; }
:global(.md-prose h5) { font-size: 1rem; }
:global(.md-prose h6) { font-size: 1rem; color: var(--semantics-content-secondary-color); }

:global(.md-prose ul),
:global(.md-prose ol) {
  margin: 0.25rem 0;
  padding-left: 1.5rem;
}
:global(.md-prose li > p) {
  margin: 0;
}

/* Make a converted/typed link visible while composing (the sent message and
   previews already style links; the editor did not). */
:global(.md-prose a) {
  color: var(--semantics-links-color);
  text-decoration: underline;
}

:global(.md-prose code) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 0 0.2rem;
  border-radius: 3px;
  font-size: 0.9em;
}

:global(.md-prose pre) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 0.5rem;
  border-radius: 4px;
  overflow-x: auto;
}

:global(.md-prose blockquote) {
  border-left: 3px solid var(--semantics-dividers-color);
  padding-left: 0.75rem;
  margin: 0.25rem 0;
  color: var(--semantics-content-secondary-color);
}

:global(.md-prose[data-placeholder]:empty::before) {
  content: attr(data-placeholder);
  color: var(--semantics-content-secondary-color);
  pointer-events: none;
}
</style>
