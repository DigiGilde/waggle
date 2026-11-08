<!--
  Markdown editor on NLDD's <nldd-text-editor> (CodeMirror 6), the typing
  surface behind MessageEditor. A *source* editor: `value` is the document, so
  there is no parse/serialise round-trip and what you type is what Mattermost
  receives. The syntax markers are hidden by NLDD's `syntax="hidden"`.

  The @-mention, ~channel and :shortcode lists run in the element's own
  typeahead popup; composerTypeaheads.ts supplies the data and the inserts.
-->
<script setup lang="ts">
import type { TypeaheadChosenDetail } from '@nldd/design-system/text-editor';
import { computed, onMounted, shallowRef, watch } from 'vue';

import { useCustomEmoji } from '../../../api/customEmoji';
import { useSettings } from '../../../api/hooks';
import type { ChannelSource, MentionSource } from '../../../types/api';
import { composerTypeaheads, recordTypeaheadChoice } from './composerTypeaheads';
import type { WaggleTextEditor } from './WaggleTextEditor';
import './WaggleTextEditor';

const props = withDefaults(
  defineProps<{
    value: string;
    onChange: (markdown: string) => void;
    placeholder?: string;
    readOnly?: boolean;
    onKeyDown?: (e: KeyboardEvent) => void;
    /** Called once the element is up, with the editor itself. */
    onReady?: (el: WaggleTextEditor) => void;
    /** Enable the notes-only `<u>` / `<mark>` support. */
    notesMarks?: boolean;
    /** Minimum visible lines - the element's own floor for the typing surface. */
    rows?: number;
    /**
     * Called on a bare Escape. Return true when focus was moved somewhere else,
     * which keeps the event from reaching the dialog and closing it.
     */
    onEscape?: () => boolean;
    accessibleLabel?: string;
    /** @-mention candidate source; omit to disable mentions. */
    mentions?: MentionSource | null;
    /** ~channel candidate source; omit to disable channel links. */
    channels?: ChannelSource | null;
    /**
     * Why `@` cannot produce candidates yet, shown instead of the "keep typing"
     * guidance. `@` only: `~` spans every team and needs no channel.
     */
    mentionUnavailableHint?: string | null;
  }>(),
  {
    readOnly: false,
    mentions: null,
    channels: null,
    notesMarks: false,
    rows: 2,
    mentionUnavailableHint: null,
  },
);

const editorEl = shallowRef<WaggleTextEditor | null>(null);
const settings = useSettings();
const checkSpelling = computed(() => settings.data.value?.spellcheck_enabled ?? true);

/** Suppress the echo when we push `value` into the element ourselves. */
let lastEmitted = props.value;

/* ---------------------------------------------------------------- typeahead */

/** The custom emoji of the server the message goes to, which mentions already name. */
const customEmoji = useCustomEmoji(() => props.mentions?.accountId);

// A getter, not the list: it arrives after mount, and the typeahead reads it per key.
function customEmojiSource(): (() => readonly string[]) | null {
  if (!props.mentions?.accountId) return null;
  return () => customEmoji.data.value ?? [];
}

function applyTypeaheads(): void {
  const el = editorEl.value;
  if (!el) return;
  el.typeaheads = composerTypeaheads({
    mentions: props.mentions,
    channels: props.channels,
    mentionUnavailableHint: props.mentionUnavailableHint,
    customEmoji: customEmojiSource(),
  });
}

watch(() => [props.mentions, props.channels, props.mentionUnavailableHint], applyTypeaheads);

function onTypeaheadChosen(e: Event): void {
  recordTypeaheadChoice((e as CustomEvent<TypeaheadChosenDetail>).detail.candidate);
}

function onKeyDownCapture(e: KeyboardEvent): void {
  // An open typeahead takes Escape itself, to close the list.
  if (e.key === 'Escape' && editorEl.value?.typeaheadOpen()) return;

  // Backspace right after a list marker: delete one character, not the whole
  // `- `. See WaggleTextEditor.atListMarkerEnd for why this is intercepted here
  // rather than bound as a keymap.
  if (
    e.key === 'Backspace' &&
    !e.metaKey && !e.ctrlKey && !e.altKey &&
    editorEl.value?.atListMarkerEnd()
  ) {
    editorEl.value.deleteCharBackward();
    e.preventDefault();
    e.stopPropagation();
    return;
  }

  // Tab indents a list item, so it can no longer be the way out of the field.
  // Escape takes that job: it moves focus to the toolbar and stops there, and
  // the next Escape - now outside the editor - closes the dialog as before.
  // Without this the editor would be a keyboard trap (WCAG 2.1.2): measured,
  // Escape from inside closes the whole composer rather than releasing focus.
  if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    const next = props.onEscape?.();
    if (next) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
  }

  // Capture phase, because CodeMirror binds keydown inside the shadow root and
  // would otherwise swallow Ctrl/Cmd+Enter and Ctrl/Cmd+K first.
  props.onKeyDown?.(e);
}

/* ------------------------------------------------------------------ wiring */

function onInput(e: Event): void {
  const el = e.target as WaggleTextEditor;
  if (el.value === lastEmitted) return;
  lastEmitted = el.value;
  props.onChange(el.value);
}

watch(
  () => props.value,
  (next) => {
    const el = editorEl.value;
    if (!el || next === lastEmitted) return;
    lastEmitted = next;
    el.value = next;
  },
);

watch(
  () => props.readOnly,
  (ro) => {
    if (editorEl.value) editorEl.value.readonly = ro;
  },
);

// The setter reconfigures a live compartment, so this can change after mount.
watch(
  () => props.notesMarks,
  (on) => {
    if (editorEl.value) editorEl.value.notesMarks = on;
  },
);

onMounted(() => {
  const el = editorEl.value;
  if (!el) return;
  el.value = props.value;
  el.readonly = props.readOnly;
  el.notesMarks = props.notesMarks;
  el.addEventListener('nldd-text-editor-typeahead', onTypeaheadChosen);
  applyTypeaheads();
  lastEmitted = props.value;
  // Fire once on mount so a caller that persists the value has it.
  props.onChange(props.value);
  props.onReady?.(el);
});

</script>

<template>
  <div :class="$style.wrap">
    <waggle-text-editor
      ref="editorEl"
      appearance="simple"
      syntax="hidden"
      resize="auto"
      :rows="rows"
      :placeholder="placeholder"
      :accessible-label="accessibleLabel"
      :no-spellcheck="!checkSpelling || undefined"
      @input="onInput"
      @keydown.capture="onKeyDownCapture"
    />
  </div>
</template>

<style module>
/* `appearance="simple"` is flush by design - the composition owns the chrome - so
   the text would sit 5px from the box border while the toolbar's button labels
   sit at 12px, and the row below would read as indented. On the wrapper, not
   the editor: NLDD drives .cm-content padding from private `--_` tokens we
   should not reach into. */
.wrap {
  display: block;
  width: 100%;
  padding: var(--primitives-space-8);
}
</style>
