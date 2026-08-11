<!--
  Notes editor: a debounced tiptap markdown editor for card notes.
  Saves 500 ms after the last keystroke. Shows an error alert when the
  last auto-save failed. Has a formatting toolbar incl. a takenlijst (task-list)
  toggle and an insert group for links + emoji (no attachments: notes have no
  Mattermost upload target).
-->
<script setup lang="ts">
import { EditorContent, useEditor, type Editor as VueEditor } from '@tiptap/vue-3';
import { onUnmounted, ref, watch } from 'vue';

import { buildExtensions } from '../composer/tiptap-extensions';
import FormatToolbar from '../composer/FormatToolbar.vue';
import LinkBar from '../composer/LinkBar.vue';
import EmojiPicker from '../composer/EmojiPicker.vue';

const props = defineProps<{
  value: string;
  /** Identifies which card a save belongs to. Read from this component's own
   * (frozen-once-unmounted) prop rather than a live parent read, so a save
   * still in flight when the card changes lands on the card it was typed
   * for - see CardDetailsModal's :key="card.id" on this component. */
  cardId: string;
  onSave: (cardId: string, markdown: string) => void;
  /** Error message from the last failed save. null/undefined = no problem. */
  error?: string | null;
}>();

const DEBOUNCE_MS = 500;

const pendingSave = ref<ReturnType<typeof setTimeout> | null>(null);
const lastEmitted = ref<string>(props.value);

const linkBarOpen = ref(false);
const emojiPickerOpen = ref(false);
function openLinkBar(): void {
  linkBarOpen.value = true;
}
function openEmojiPicker(): void {
  emojiPickerOpen.value = !emojiPickerOpen.value;
}
function insertEmoji(emoji: { name: string; unicode: string }): void {
  editor.value?.chain().focus().insertContent(emoji.unicode).run();
  emojiPickerOpen.value = false;
}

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
  editorProps: {
    handleKeyDown: (_view, event) => {
      if ((event.metaKey || event.ctrlKey) && (event.key === 'k' || event.key === 'K')) {
        event.preventDefault();
        openLinkBar();
        return true;
      }
      return false;
    },
  },
  onCreate: ({ editor: e }) => {
    const md = getMarkdown(e as unknown as VueEditor);
    lastEmitted.value = md;
    props.onSave(props.cardId, md);
  },
  onUpdate: ({ editor: e }) => {
    const md = getMarkdown(e as unknown as VueEditor);
    if (md === lastEmitted.value) return;
    lastEmitted.value = md;
    if (pendingSave.value !== null) clearTimeout(pendingSave.value);
    pendingSave.value = setTimeout(() => {
      pendingSave.value = null;
      props.onSave(props.cardId, md);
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
  if (pendingSave.value !== null) {
    // The debounce timer dies with this instance (e.g. CardDetailsModal
    // stepping to another card within the 500ms window) - flush now rather
    // than losing what the user typed. props.cardId is this instance's own,
    // frozen at whatever card it was mounted for.
    clearTimeout(pendingSave.value);
    props.onSave(props.cardId, lastEmitted.value);
  }
  editor.value?.destroy();
});

// Test-only access to drive real ProseMirror transactions (see
// NotesEditor.stepping.test.ts) - editor.commands.setContent(..., true)
// exercises the same onUpdate path a real keystroke does.
defineExpose({ editor });
</script>

<template>
  <div :class="$style.wrapper">
    <EditorContent :editor="editor" />
    <LinkBar
      v-if="linkBarOpen"
      :editor="editor ?? null"
      @close="linkBarOpen = false"
    />
    <div :class="$style.emojiAnchor">
      <EmojiPicker
        v-if="emojiPickerOpen"
        @select="insertEmoji"
        @close="emojiPickerOpen = false"
      />
    </div>
    <div class="composer-footer">
      <FormatToolbar
        :editor="editor ?? null"
        :show-insert="true"
        :show-attach="false"
        :show-todo="true"
        :show-underline="true"
        :show-highlight="true"
        @open-link="openLinkBar"
        @open-emoji="openEmojiPicker"
      />
    </div>
    <div v-if="error" :class="$style.error" role="alert">
      Opslaan mislukt: {{ error }}
    </div>
  </div>
</template>

<style module>


/* Anchor so the emoji picker pops up above the toolbar instead of pushing the
   layout (mirrors ReplyComposer). The picker root is the direct child div. */
.emojiAnchor {
  position: relative;
}
.emojiAnchor > div {
  position: absolute;
  bottom: calc(100% + var(--primitives-space-4));
  left: 0;
  top: auto;
  z-index: 1;
}

.wrapper {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
  position: relative;
  cursor: text;
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-sm);
  background: var(--semantics-surfaces-base-background-color);
  /* Keep the text inset identical to ReplyComposer: space-1 outer here plus
     0.5rem inner on .ProseMirror below = 12px, matching its wrapper + .md-prose. */
  padding: var(--primitives-space-4);
  transition: border-color var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default), box-shadow var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default);
}

.wrapper:focus-within {
  border-color: var(--semantics-links-color);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--semantics-links-color) 20%, transparent);
}

.wrapper :global(.ProseMirror) {
  min-height: var(--composer-workspace-min-height);
  outline: none;
  box-shadow: none;
  font-family: inherit;
  line-height: 1.45;
  color: var(--semantics-content-color);
  /* Match MarkdownEditor's .md-prose inner padding. */
  padding: 0.5rem 0.5rem;
}

.wrapper :global(.ProseMirror p) {
  margin: 0.25rem 0;
}

.wrapper :global(.ProseMirror blockquote) {
  border-left: 2px solid var(--semantics-dividers-color);
  padding-left: var(--primitives-space-8);
  color: var(--semantics-content-secondary-color);
  margin: 0.25rem 0;
}

.wrapper :global(.ProseMirror code) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 0 0.2rem;
  border-radius: 3px;
  font-size: 0.9em;
}
.wrapper :global(.ProseMirror pre) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 0.5rem;
  border-radius: 4px;
  overflow-x: auto;
  margin: 0.25rem 0;
}
.wrapper :global(.ProseMirror pre code) {
  display: block;
  background: none;
  padding: 0;
  font-size: inherit;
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
  margin: 0 0 var(--primitives-space-8) 0;
}
.wrapper :global(ul[data-type="taskList"] li) {
  display: flex;
  align-items: flex-start;
  gap: var(--primitives-space-8);
  margin: 0 0 var(--primitives-space-4) 0;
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
  bottom: var(--primitives-space-8);
  color: var(--semantics-categories-critical-tinted-content-color);
  background: var(--semantics-categories-critical-tinted-background-color);
  padding: 1px 8px;
  border-radius: var(--primitives-corner-radius-xs);
  font-weight: var(--primitives-font-weight-body-medium);
  max-width: calc(100% - var(--primitives-space-16) * 2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
