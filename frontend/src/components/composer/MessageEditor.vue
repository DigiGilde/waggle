<!--
  The shared composer editor: MarkdownEditor + the formatting toolbar, link bar,
  emoji picker and (optionally) @-mention autocomplete, wired once so the reply
  composer and the new-message composer stay in step. Mentions are scoped by the
  caller through `mentionFetch` (a card's channel, or the chosen target channel).

  Layout: editor on top, a `#between` slot (attachment chips, live regions), then
  a footer row with the toolbar on the left and an `#actions` slot (the send
  button) on the right. Ctrl/Cmd+K opens the link bar; Ctrl/Cmd+Enter emits
  `submit`; Ctrl/Cmd+Shift+Enter emits `schedule` (opens the send button's
  schedule popover); the paperclip emits `attach` so the caller drives its own
  file input.
-->
<script setup lang="ts">
import { shallowRef, watch } from 'vue';
import type { Editor } from '@tiptap/core';

import MarkdownEditor from './MarkdownEditor.vue';
import FormatToolbar from './FormatToolbar.vue';
import LinkBar from './LinkBar.vue';
import EmojiPicker from './EmojiPicker.vue';
import { MentionSuggest, type MentionFetcher } from './extensions/mentionSuggest';

const props = withDefaults(
  defineProps<{
    value: string;
    placeholder?: string;
    disabled?: boolean;
    /** Interactive task-lists + the todo toolbar button. */
    tasks?: boolean;
    /** @-mention candidate source; omit to disable mentions for this editor. */
    mentionFetch?: MentionFetcher | null;
    /** MM account, threaded to the mention autocomplete for candidate avatars. */
    accountId?: string | null;
    ariaLabel?: string;
    /**
     * Minimum height of the typing surface, as a CSS length. The box grows with
     * it and the toolbar stays right below the text; putting the height on the
     * box instead leaves the slack under the toolbar.
     */
    minHeight?: string;
  }>(),
  { disabled: false, tasks: false, mentionFetch: null, accountId: null, minHeight: '3rem' },
);
const emit = defineEmits<{ change: [md: string]; submit: []; attach: []; schedule: [] }>();

// shallowRef: keep the Tiptap editor out of Vue's deep reactivity (proxying it
// breaks ProseMirror transactions). Captured once the editor is ready.
const editor = shallowRef<Editor | null>(null);
const linkBarOpen = shallowRef(false);
const emojiPickerOpen = shallowRef(false);

// Built once: the fetcher is a stable closure that reads the current scope at
// call time, so a changing target channel needs no editor rebuild.
const mentionExtensions = props.mentionFetch
  ? [MentionSuggest.configure({ fetch: props.mentionFetch, accountId: props.accountId })]
  : [];

function handleEditorReady(e: Editor): void {
  editor.value = e;
}
function openLinkBar(): void {
  if (props.disabled) return;
  linkBarOpen.value = true;
}
function openEmojiPicker(): void {
  if (props.disabled) return;
  emojiPickerOpen.value = !emojiPickerOpen.value;
}
function insertEmoji(emoji: { name: string; unicode: string }): void {
  editor.value?.chain().focus().insertContent(emoji.unicode).run();
  emojiPickerOpen.value = false;
}

function onKeyDown(e: KeyboardEvent): void {
  // Ctrl/Cmd+K opens the link bar even on an empty editor (insert a fresh link).
  if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    openLinkBar();
    return;
  }
  // Checked before the plain Cmd/Ctrl+Enter below, since Shift is also held
  // here and would otherwise fall through to it as well.
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'Enter') {
    e.preventDefault();
    emit('schedule');
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    emit('submit');
  }
}

// Return focus to the editor (e.g. after a chip's remove button was clicked and
// the button that had focus vanished).
function focus(): void {
  if (editor.value) {
    editor.value.chain().focus().run();
    return;
  }
  // useEditor() creates the Tiptap instance in its own onMounted, which can
  // still be pending here: Modal's `open` event (CardDetailsModal's
  // 'r'-triggered focus call) fires ms BEFORE this editor's onCreate. Wait
  // for the editor once rather than guessing a delay.
  const stop = watch(editor, (e) => {
    if (!e) return;
    stop();
    e.chain().focus().run();
  });
}

// The whole box behaves like one input: a click on its padding lands in the
// editor. Clicks on a real control inside it are left alone.
function handleBoxClick(e: MouseEvent): void {
  const t = e.target as HTMLElement | null;
  if (!t || t.closest('button, a, input, textarea, [contenteditable], nldd-button, nldd-icon-button')) return;
  focus();
}
defineExpose({ focus });
</script>

<template>
  <div
    :class="[$style.editor, 'field-box']"
    :style="{ '--editor-min-height': minHeight }"
    @click="handleBoxClick"
  >
    <slot name="above" />
    <MarkdownEditor
      :value="value"
      :on-change="(md: string) => emit('change', md)"
      :placeholder="placeholder"
      :read-only="disabled"
      :tasks="tasks"
      :aria-label="ariaLabel"
      :extra-extensions="mentionExtensions"
      :on-ready="handleEditorReady"
      :on-key-down="onKeyDown"
    />
    <LinkBar
      v-if="linkBarOpen"
      :editor="editor"
      @close="linkBarOpen = false"
    />
    <div :class="$style.emojiAnchor">
      <EmojiPicker
        v-if="emojiPickerOpen"
        @select="insertEmoji"
        @close="emojiPickerOpen = false"
      />
    </div>

    <slot name="between" />

    <div :class="[$style.footer, 'composer-footer']">
      <div :class="$style.footerLeft">
        <FormatToolbar
          :editor="editor"
          :show-todo="tasks"
          @open-link="openLinkBar"
          @attach="emit('attach')"
          @open-emoji="openEmojiPicker"
        />
      </div>
      <slot name="actions" />
    </div>
  </div>
</template>

<style module>
/* The composer owns its own frame: border, radius and focus glow come from the
   shared `.field-box`, the padding from here. Consumers used to declare this
   themselves, which is how the three composers drifted apart. */
.editor {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
  padding: var(--primitives-space-4);
}

.editor :global(.ProseMirror) {
  outline: none;
  min-height: var(--editor-min-height, 3rem);
}

.editor :global(.ProseMirror):focus,
.editor :global(.ProseMirror):focus-visible {
  outline: none;
  box-shadow: none;
}

.editor :global(.ProseMirror p.is-editor-empty:first-child::before) {
  color: var(--semantics-content-secondary-color);
  content: attr(data-placeholder);
  float: left;
  height: 0;
  pointer-events: none;
}

.editor :global(ul[data-type="taskList"]) {
  list-style: none;
  padding-left: 0;
  margin: 0 0 var(--primitives-space-8) 0;
}
.editor :global(ul[data-type="taskList"] li) {
  display: flex;
  align-items: flex-start;
  gap: var(--primitives-space-8);
  margin: 0 0 var(--primitives-space-4) 0;
}
.editor :global(ul[data-type="taskList"] li > label) {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  margin-top: 3px;
}
.editor :global(ul[data-type="taskList"] li > label > input[type="checkbox"]) {
  width: 16px;
  height: 16px;
  accent-color: var(--semantics-links-color);
  cursor: pointer;
}
.editor :global(ul[data-type="taskList"] li > div) {
  flex: 1;
  min-width: 0;
}
.editor :global(ul[data-type="taskList"] li > div > p) { margin: 0; }
.editor :global(ul[data-type="taskList"] li[data-checked="true"] > div) {
  color: var(--semantics-content-secondary-color);
  text-decoration: line-through;
}

/* Anchor so the emoji picker pops up above the toolbar instead of pushing the
   layout. The picker root (EmojiPicker's own absolute element) is the direct
   child div. */
.emojiAnchor {
  position: relative;
}
.emojiAnchor > div {
  position: absolute;
  bottom: calc(100% + var(--primitives-space-4));
  left: 0;
  top: auto;
}

/* Metrics come from the shared `.composer-footer`; this adds only the layout. */
.footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--primitives-space-8);
}

.footerLeft {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-4);
  min-width: 0;
  flex-wrap: wrap;
}
</style>
