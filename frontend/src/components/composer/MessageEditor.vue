<!--
  The shared composer editor: NlddMarkdownEditor + the formatting toolbar, link bar,
  emoji picker and (optionally) @-mention and ~channel autocomplete, wired once
  so the reply composer and the new-message composer stay in step. Both
  autocompletes are scoped by the caller through `mentions` / `channels` (a
  card's channel, or the chosen target channel).

  Ctrl/Cmd+K opens the link bar; Ctrl/Cmd+Enter emits `submit`;
  Ctrl/Cmd+Shift+Enter emits `schedule` (opens the send button's schedule
  popover); the paperclip runs `onAttach`, so the caller drives its own file input.
-->
<script setup lang="ts">
import { nextTick, shallowRef, watch } from 'vue';
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';

import type { ChannelSource, MentionSource } from '../../types/api';
import NlddMarkdownEditor from './nldd/NlddMarkdownEditor.vue';
import FormatToolbar from './FormatToolbar.vue';
import LinkBar from './LinkBar.vue';
import EmojiPicker from './EmojiPicker.vue';
import type { WaggleTextEditor } from './nldd/WaggleTextEditor';

const props = withDefaults(
  defineProps<{
    value: string;
    /**
     * Accessible name for the typing surface. Deliberately not `ariaLabel`:
     * vue-tsc treats `aria-*` as a plain HTML attribute and never binds it to a
     * prop, so an `ariaLabel` prop type-checks at every call site whether or not
     * it is passed, and arrives as undefined.
     */
    accessibleLabel: string;
    /** What a page reload would lose here, for the message that the editor did not load. */
    reloadWarning?: string;
    placeholder?: string;
    disabled?: boolean;
    /** Handles the paperclip; omit it and there is no attachment button. */
    onAttach?: (() => void) | null;
    /**
     * Enable `<u>` and `<mark>` and their toolbar buttons. Notes only: MM
     * renders neither, so a message using them would change on send.
     */
    notesMarks?: boolean;
    /**
     * @-mention candidates; omit to disable mentions for this editor. Its
     * `accountId` also brings that server's custom emoji to `:` and the picker.
     */
    mentions?: MentionSource | null;
    /** ~channel candidates; omit to disable channel links for this editor. */
    channels?: ChannelSource | null;
    /**
     * Why `@` has nothing to offer yet, shown instead of the "keep typing"
     * guidance. `@` only: `~` searches every team and needs no channel.
     */
    mentionUnavailableHint?: string | null;
    /**
     * Minimum visible lines, forwarded to the element's own `rows`. A height on
     * the box instead leaves the slack under the toolbar.
     */
    rows?: number;
  }>(),
  {
    disabled: false,
    onAttach: null,
    notesMarks: false,
    mentions: null,
    channels: null,
    mentionUnavailableHint: null,
    rows: 2,
  },
);
const emit = defineEmits<{ change: [md: string]; submit: []; schedule: [] }>();

// shallowRef: the element is a web component, not reactive data.
const nlddEl = shallowRef<WaggleTextEditor | null>(null);
const fieldRef = shallowRef<InstanceType<typeof NlddMarkdownEditor> | null>(null);
const toolbarRef = shallowRef<HTMLElement | null>(null);
const emojiPopEl = shallowRef<HTMLElement | null>(null);
const boxRef = shallowRef<HTMLElement | null>(null);

const linkBarOpen = shallowRef(false);
const emojiPickerOpen = shallowRef(false);

/** Anchors the picker to the emoji button; `flip` and `shift` keep it on screen in a short window. */
watch(emojiPickerOpen, async (open) => {
  if (!open) return;
  await nextTick();
  const button = toolbarRef.value?.querySelector<HTMLElement>('[data-testid="fmt-emoji"]');
  const pop = emojiPopEl.value;
  if (!button || !pop) return;
  const stop = autoUpdate(button, pop, () => {
    void computePosition(button, pop, {
      strategy: 'fixed',
      placement: 'top-end',
      middleware: [offset(4), flip(), shift({ padding: 8 })],
    }).then(({ x, y }) => {
      pop.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    });
  });
  const done = watch(emojiPickerOpen, (still) => {
    if (still) return;
    stop();
    done();
  });
});

function handleReady(el: WaggleTextEditor): void {
  nlddEl.value = el;
}
function openLinkBar(): void {
  if (props.disabled || !nlddEl.value) return;
  linkBarOpen.value = true;
}
function openEmojiPicker(): void {
  if (props.disabled) return;
  emojiPickerOpen.value = !emojiPickerOpen.value;
}
function insertEmoji(emoji: { name: string; unicode: string | null }): void {
  // A custom emoji has no character: Mattermost renders `:name:` itself.
  nlddEl.value?.insertAtCursor(emoji.unicode ?? `:${emoji.name}: `);
  emojiPickerOpen.value = false;
}

/** Both popovers take focus (URL field, emoji search); hand it back or it lands on <body> (WCAG 2.4.3). */
function closePopover(which: 'link' | 'emoji'): void {
  if (which === 'link') linkBarOpen.value = false;
  else emojiPickerOpen.value = false;
  focus();
}

/**
 * Escape hands focus to the first toolbar button. Not a blur: focus has to land
 * somewhere a keyboard user can carry on from, and the toolbar is the nearest
 * thing that belongs to this composer. Returns false when the toolbar is not
 * there yet, so the dialog still gets its Escape.
 */
function releaseFocus(): boolean {
  const first = toolbarRef.value?.querySelector<HTMLElement>('[data-testid="fmt-heading"]');
  if (!first) return false;
  first.focus();
  return true;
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
  if (nlddEl.value) {
    nlddEl.value.focus();
    // Focus alone does not move the page. On a long card `r` put the caret in a
    // composer 800px below the fold, so the reply looked like it had not
    // opened. CodeMirror scrolls its own inner scroller, not the dialog's.
    boxRef.value?.scrollIntoView({ block: 'nearest' });
    return;
  }
  // Still loading: the loading box holds the focus and passes it on.
  if (fieldRef.value?.focusWhileLoading()) {
    boxRef.value?.scrollIntoView({ block: 'nearest' });
    return;
  }
  // The element reports itself through `onReady`, which can still be pending
  // here: Modal's `open` event (CardDetailsModal's 'r'-triggered focus call)
  // fires before the custom element has mounted its view. Wait for it once
  // rather than guessing a delay.
  const stop = watch(nlddEl, (el) => {
    if (!el) return;
    stop();
    el.focus();
    boxRef.value?.scrollIntoView({ block: 'nearest' });
  });
}

// The whole box behaves like one input: a click on its *padding* lands in the
// editor, on the line nearest the point clicked. `focusFromPoint` is what NLDD
// ships for this - a plain focus() restores the previous caret, so a click below
// the last line would drop you back where you were.
//
// The composedPath check is load-bearing: a click inside the editor is
// retargeted at the shadow boundary, so `e.target` is the host, which is not
// `[contenteditable]` and sails past the selector below. Forwarding those
// collapsed the selection on the second click of a double-click.
function handleBoxClick(e: MouseEvent): void {
  const el = nlddEl.value;
  if (el && e.composedPath().includes(el)) return;
  const t = e.target as HTMLElement | null;
  if (!t || t.closest('button, a, input, textarea, [contenteditable], nldd-button, nldd-icon-button')) return;
  if (el) el.focusFromPoint(e.clientX, e.clientY);
  else fieldRef.value?.focusWhileLoading();
}
defineExpose({ focus });
</script>

<template>
  <div
    ref="boxRef"
    :class="[$style.editor, 'field-box']"
    @click="handleBoxClick"
  >
    <slot name="above" />
    <div :class="$style.editorScroll">
      <NlddMarkdownEditor
        ref="fieldRef"
        :value="value"
        :on-change="(md: string) => emit('change', md)"
        :placeholder="placeholder"
        :read-only="disabled"
        :accessible-label="accessibleLabel"
        :reload-warning="reloadWarning"
        :mentions="mentions"
        :channels="channels"
        :mention-unavailable-hint="mentionUnavailableHint"
        :notes-marks="notesMarks"
        :rows="rows"
        :on-ready="handleReady"
        :on-escape="releaseFocus"
        :on-key-down="onKeyDown"
      />
    </div>
    <LinkBar
      v-if="linkBarOpen"
      :editor="nlddEl"
      @close="closePopover('link')"
    />
    <div
      v-if="emojiPickerOpen"
      ref="emojiPopEl"
      :class="$style.emojiPop"
    >
      <EmojiPicker
        :account-id="mentions?.accountId ?? null"
        @select="insertEmoji"
        @close="closePopover('emoji')"
      />
    </div>

    <slot name="between" />

    <div :class="[$style.footer, 'composer-footer']">
      <div
        ref="toolbarRef"
        :class="[$style.footerLeft, 'composer-toolbar-slot']"
      >
        <FormatToolbar
          :editor="nlddEl"
          :on-attach="onAttach"
          :notes-marks="notesMarks"
          @open-link="openLinkBar"
          @open-emoji="openEmojiPicker"
        />
      </div>
      <div
        v-if="$slots.actions"
        :class="$style.actions"
      >
        <slot name="actions" />
      </div>
    </div>
  </div>
</template>

<style module>
/* The composer owns its own frame: border, radius and focus glow come from the
   shared `.field-box`, the padding from here. */
.editor {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
  padding: var(--primitives-space-4);
}

/* The text scrolls, the toolbar does not, so the toolbar and the send button
   stay next to the text instead of being pushed away by it.

   Two limits, whichever is smaller. `lh` is the editor's own line, the unit
   NLDD sizes the floor in (`rows * 1lh`), so the ceiling tracks the text and
   lands on a line boundary instead of clipping one. `dvh` because a line count
   alone is not enough: nldd-window is content-sized up to `100dvh - inset`, and
   measured at 560px tall a 14-line cap put the toolbar 168px below the fold in
   the new-message window. */
.editorScroll {
  max-height: min(20lh, 45dvh);
  overflow-y: auto;
}

/* Placed against the emoji button by floating-ui; see the watcher on
   `emojiPickerOpen`. */
.emojiPop {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 1000;
}
/* The picker's own root is `position: absolute`, for a consumer that wraps it
   in a relative anchor (ReactionBar does). Left alone it takes itself out of
   flow, this wrapper measures 0x0, and floating-ui places an empty box. */
.emojiPop > div {
  position: static;
}

/* Metrics come from the shared `.composer-footer`; this adds only the layout. */
/* Wraps only where even the smallest toolbar (Paragraaf and Meer) cannot sit
   next to the send button, around 320px: the actions then get their own line. */
.footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: var(--primitives-space-8);
}

.actions {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  margin-inline-start: auto;
}

.footerLeft {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-4);
  min-width: 0;
  flex-wrap: wrap;
}
</style>
