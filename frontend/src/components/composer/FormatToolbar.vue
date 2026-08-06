<!--
  Composer formatting toolbar, built on NLDD primitives (nldd-icon-button,
  nldd-menu). Editor-mutating logic lives in composerCommands.ts so it stays
  unit-testable; this component is the (web-component) UI, verified via e2e.

  Layout: [Paragraaf/Kop ▾] | [vet cursief] [strike code | lijsten citaat
  codeblok] | [link bijlage emoji]. On narrow widths the middle group collapses
  into a "..." (Meer) menu via a container query - the inline buttons hide and
  the menu (same actions, reactive active-state) appears.

  Link/bijlage/emoji emit to the parent. Underline is omitted (no MM support).
-->
<script setup lang="ts">
import type { Editor } from '@tiptap/core';
import { computed, onBeforeUnmount, ref, toRaw, watch } from 'vue';

import {
  HEADING_LEVELS,
  OVERFLOW_FORMAT_ITEMS,
  PRIMARY_FORMAT_ITEMS,
  activeFormatKeys,
  activeHeadingLevel,
  runFormat,
  setBlockLevel,
  type BlockLevel,
} from './composerCommands';

const props = withDefaults(
  defineProps<{
    editor: Editor | null;
    /** Show the insert group (link/bijlage/emoji). Off for a bare editor. */
    showInsert?: boolean;
    /** Include the bijlage (attachment) button in the insert group. Composer
     * uploads to Mattermost; notes have no upload target, so they opt out. */
    showAttach?: boolean;
    /** Show the takenlijst (task-list) toggle. On for notes (tasks enabled). */
    showTodo?: boolean;
    /** Show the underline mark toggle (notes-only). */
    showUnderline?: boolean;
    /** Show the highlight mark toggle (notes-only). */
    showHighlight?: boolean;
  }>(),
  {
    showInsert: true,
    showAttach: true,
    showTodo: false,
    showUnderline: false,
    showHighlight: false,
  },
);
const emit = defineEmits<{
  (e: 'open-link'): void;
  (e: 'attach'): void;
  (e: 'open-emoji'): void;
}>();

// Overflow groups, collapsed one at a time as the composer narrows (progressive
// overflow): insert first, then block, then the extra marks.
const MARK_KEYS = new Set(['strike', 'code']);
const OVERFLOW_MARKS = OVERFLOW_FORMAT_ITEMS.filter((i) => MARK_KEYS.has(i.key));
const OVERFLOW_BLOCKS = OVERFLOW_FORMAT_ITEMS.filter((i) => !MARK_KEYS.has(i.key));
// The list-type blocks group with the task-list; quote/codeblock sit past a divider.
const BLOCK_LIST_KEYS = new Set(['bulletList', 'orderedList']);
const OVERFLOW_LIST_BLOCKS = OVERFLOW_BLOCKS.filter((i) => BLOCK_LIST_KEYS.has(i.key));
const OVERFLOW_OTHER_BLOCKS = OVERFLOW_BLOCKS.filter((i) => !BLOCK_LIST_KEYS.has(i.key));

// Insert actions (open a popover / file picker) rather than editor toggles.
// They sit inline on wide screens and collapse into the "Meer" menu on narrow.
const INSERT_ITEMS = [
  { key: 'link', icon: 'link', label: 'Link', accessible: 'Link toevoegen' },
  { key: 'attach', icon: 'paperclip', label: 'Bijlage', accessible: 'Bijlage toevoegen' },
  { key: 'emoji', icon: 'face-smiling', label: 'Emoji', accessible: 'Emoji toevoegen' },
] as const;
const INSERT_KEYS = new Set<string>(['link', 'attach', 'emoji']);

const insertItems = computed(() =>
  props.showAttach ? INSERT_ITEMS : INSERT_ITEMS.filter((i) => i.key !== 'attach'),
);

function onInsert(key: string): void {
  if (key === 'link') emit('open-link');
  else if (key === 'attach') emit('attach');
  else if (key === 'emoji') emit('open-emoji');
}

// A Tiptap editor received through reactive props gets proxied; issuing
// commands on the proxy throws "mismatched transaction". Always unwrap first.
function raw(): Editor | null {
  return props.editor ? toRaw(props.editor) : null;
}

// isActive() is not reactive; recompute on every transaction into refs the
// template tracks.
const activeMarks = ref<Set<string>>(new Set());
const headingLevel = ref<BlockLevel>(0);
const todoActive = ref(false);
const underlineActive = ref(false);
const highlightActive = ref(false);
function recompute() {
  const e = raw();
  activeMarks.value = e ? activeFormatKeys(e) : new Set();
  headingLevel.value = e ? activeHeadingLevel(e) : 0;
  todoActive.value = e ? e.isActive('taskList') : false;
  underlineActive.value = e ? e.isActive('underline') : false;
  highlightActive.value = e ? e.isActive('highlight') : false;
}

function toggleTodo(): void {
  raw()?.chain().focus().toggleTaskList().run();
}
function toggleUnderline(): void {
  raw()?.chain().focus().toggleUnderline().run();
}
function toggleHighlight(): void {
  raw()?.chain().focus().toggleHighlight().run();
}

watch(
  () => props.editor,
  (e, prev) => {
    if (prev) toRaw(prev).off('transaction', recompute);
    if (e) toRaw(e).on('transaction', recompute);
    recompute();
  },
  { immediate: true },
);

const headingLabel = computed(() =>
  headingLevel.value === 0 ? 'Paragraaf' : `Kop ${headingLevel.value}`,
);

function variantFor(key: string) {
  return activeMarks.value.has(key) ? 'neutral-tinted' : 'neutral-transparent';
}

function onFormat(key: string): void {
  const e = raw();
  if (e) runFormat(e, key);
}

// Both menus sit in their button's `popup` slot, so opening, anchoring,
// closing and the aria-haspopup/aria-expanded pair are the component's job.
// nldd-menu also closes itself on `select` (it collapses its own chain), which
// is why neither handler below hides anything.

function onHeadingSelect(e: Event): void {
  const value = (e.target as HTMLElement | null)?.getAttribute('value');
  if (value === null || value === undefined) return;
  const editor = raw();
  if (editor) setBlockLevel(editor, Number(value) as BlockLevel);
}

function onMoreSelect(e: Event): void {
  const value = (e.target as HTMLElement | null)?.getAttribute('value');
  if (!value) return;
  if (value === 'todo') {
    toggleTodo();
  } else if (value === 'underline') {
    toggleUnderline();
  } else if (value === 'highlight') {
    toggleHighlight();
  } else if (INSERT_KEYS.has(value)) {
    onInsert(value);
  } else {
    onFormat(value);
  }
}

onBeforeUnmount(() => {
  raw()?.off('transaction', recompute);
});
</script>

<template>
  <div
    :class="[$style.toolbar, showInsert ? '' : $style.noInsert]"
    role="toolbar"
    aria-label="Opmaak"
  >
    <!-- Paragraaf / Kop dropdown. The menu sits in the button's `popup` slot,
         which anchors it, toggles it and keeps aria-haspopup/aria-expanded in
         sync; `expandable` supplies the chevron. -->
    <nldd-button
      variant="neutral-transparent"
      size="sm"
      expandable
      popup-type="menu"
      :text="headingLabel"
      :disabled="!editor"
      data-testid="fmt-heading"
    >
      <nldd-menu
        slot="popup"
        class="composer-fmt-menu"
        placement="bottom-start"
        width="180px"
        @select="onHeadingSelect"
      >
        <nldd-menu-item
          value="0"
          text="Paragraaf"
          icon="paragraph-sign"
          type="radio"
          :selected="headingLevel === 0"
        />
        <nldd-menu-item
          v-for="l in HEADING_LEVELS"
          :key="l"
          :value="String(l)"
          :text="`Kop ${l}`"
          :icon="`heading-${l}`"
          type="radio"
          :selected="headingLevel === l"
        />
      </nldd-menu>
    </nldd-button>

    <span
      :class="$style.divider"
      aria-hidden="true"
    />

    <!-- Always-inline marks: vet, cursief -->
    <nldd-icon-button
      v-for="item in PRIMARY_FORMAT_ITEMS"
      :key="item.key"
      :icon="item.icon"
      :text="item.label"
      :accessible-label="item.label"
      size="sm"
      :variant="variantFor(item.key)"
      :data-testid="`fmt-${item.key}`"
      :disabled="!editor"
      @click="onFormat(item.key)"
    />

    <!-- Inline group: extra marks (underline, strike, code, highlight). Part of
         the inline-mark block with vet/cursief, so no leading divider here. -->
    <span :class="$style.iMarks">
      <nldd-icon-button
        v-if="showUnderline"
        icon="underlined"
        text="Onderstrepen"
        accessible-label="Onderstrepen"
        size="sm"
        :variant="underlineActive ? 'neutral-tinted' : 'neutral-transparent'"
        data-testid="fmt-underline"
        :disabled="!editor"
        @click="toggleUnderline"
      />
      <nldd-icon-button
        v-for="item in OVERFLOW_MARKS"
        :key="item.key"
        :icon="item.icon"
        :text="item.label"
        :accessible-label="item.label"
        size="sm"
        :variant="variantFor(item.key)"
        :data-testid="`fmt-${item.key}`"
        :disabled="!editor"
        @click="onFormat(item.key)"
      />
      <nldd-icon-button
        v-if="showHighlight"
        icon="highlighter"
        text="Markeren"
        accessible-label="Markeren"
        size="sm"
        :variant="highlightActive ? 'neutral-tinted' : 'neutral-transparent'"
        data-testid="fmt-highlight"
        :disabled="!editor"
        @click="toggleHighlight"
      />
    </span>

    <!-- Inline group: lists (opsomming, genummerd, takenlijst) | citaat, codeblok -->
    <span :class="$style.iBlock">
      <span
        :class="$style.divider"
        aria-hidden="true"
      />
      <nldd-icon-button
        v-for="item in OVERFLOW_LIST_BLOCKS"
        :key="item.key"
        :icon="item.icon"
        :text="item.label"
        :accessible-label="item.label"
        size="sm"
        :variant="variantFor(item.key)"
        :data-testid="`fmt-${item.key}`"
        :disabled="!editor"
        @click="onFormat(item.key)"
      />
      <nldd-icon-button
        v-if="showTodo"
        icon="check-list"
        text="Takenlijst"
        accessible-label="Takenlijst"
        size="sm"
        :variant="todoActive ? 'neutral-tinted' : 'neutral-transparent'"
        data-testid="fmt-todo"
        :disabled="!editor"
        @click="toggleTodo"
      />
      <span
        :class="$style.divider"
        aria-hidden="true"
      />
      <nldd-icon-button
        v-for="item in OVERFLOW_OTHER_BLOCKS"
        :key="item.key"
        :icon="item.icon"
        :text="item.label"
        :accessible-label="item.label"
        size="sm"
        :variant="variantFor(item.key)"
        :data-testid="`fmt-${item.key}`"
        :disabled="!editor"
        @click="onFormat(item.key)"
      />
    </span>

    <!-- Inline group: insert actions (link, bijlage, emoji). Collapses first. -->
    <span
      v-if="showInsert"
      :class="$style.iInsert"
    >
      <span
        :class="$style.divider"
        aria-hidden="true"
      />
      <nldd-icon-button
        v-for="item in insertItems"
        :key="item.key"
        :icon="item.icon"
        :text="item.label"
        :accessible-label="item.accessible"
        size="sm"
        variant="neutral-transparent"
        :data-testid="`fmt-${item.key}`"
        :disabled="item.key !== 'attach' && !editor"
        @click="onInsert(item.key)"
      />
    </span>

    <!-- "Meer" overflow button: shown once any group collapses. The menu items
         reveal per group at the same widths their inline buttons hide. -->
    <span :class="$style.moreWrap">
      <nldd-icon-button
        icon="ellipsis"
        accessible-label="Meer opmaak"
        size="sm"
        variant="neutral-transparent"
        popup-type="menu"
        :disabled="!editor"
        data-testid="fmt-more"
      >
        <nldd-menu
          slot="popup"
          class="composer-fmt-menu"
          placement="bottom-start"
          width="220px"
          @select="onMoreSelect"
        >
          <nldd-menu-item
            v-if="showUnderline"
            :class="$style.mMarks"
            value="underline"
            text="Onderstrepen"
            icon="underlined"
          />
          <nldd-menu-item
            v-for="item in OVERFLOW_MARKS"
            :key="item.key"
            :class="$style.mMarks"
            :value="item.key"
            :text="item.label"
            :icon="item.icon"
          />
          <nldd-menu-item
            v-if="showHighlight"
            :class="$style.mMarks"
            value="highlight"
            text="Markeren"
            icon="highlighter"
          />
          <nldd-menu-divider :class="$style.dBlock" />
          <nldd-menu-item
            v-for="item in OVERFLOW_LIST_BLOCKS"
            :key="item.key"
            :class="$style.mBlock"
            :value="item.key"
            :text="item.label"
            :icon="item.icon"
          />
          <nldd-menu-item
            v-if="showTodo"
            :class="$style.mBlock"
            value="todo"
            text="Takenlijst"
            icon="check-list"
          />
          <nldd-menu-item
            v-for="item in OVERFLOW_OTHER_BLOCKS"
            :key="item.key"
            :class="$style.mBlock"
            :value="item.key"
            :text="item.label"
            :icon="item.icon"
          />
          <template v-if="showInsert">
            <nldd-menu-divider :class="$style.dInsert" />
            <nldd-menu-item
              v-for="item in insertItems"
              :key="item.key"
              :class="$style.mInsert"
              :value="item.key"
              :text="item.label"
              :icon="item.icon"
            />
          </template>
        </nldd-menu>
      </nldd-icon-button>
    </span>
  </div>
</template>

<style module>
.toolbar {
  display: flex;
  align-items: center;
  gap: 1px;
  flex-wrap: wrap;
}

.divider {
  width: 1px;
  align-self: stretch;
  min-height: 1.25rem;
  margin: 0 var(--primitives-space-4);
  background: var(--semantics-dividers-color);
}

/* Progressive overflow (container = composer footer, see ReplyComposer). As the
   composer narrows, groups move into the "Meer" menu one at a time: insert
   first, then block, then the extra marks. Each inline group and its matching
   menu items flip at the same breakpoint, so an item is never in both places.
   The menu dividers appear only when both adjacent groups are present. */
.iMarks,
.iBlock,
.iInsert { display: contents; }
.moreWrap { display: none; }
.mMarks,
.mBlock,
.mInsert,
.dBlock,
.dInsert { display: none; }

/* Step 1: insert group -> menu (composer only; notes have no insert group, so
   their "..." button appears one step later, at the block breakpoint). */
@container composer (max-width: 720px) {
  .iInsert { display: none; }
  .mInsert { display: block; }
  .toolbar:not(.noInsert) .moreWrap { display: inline-flex; align-items: center; }
}
/* Step 2: + block group -> menu */
@container composer (max-width: 600px) {
  .iBlock { display: none; }
  .mBlock,
  .dInsert { display: block; }
  .moreWrap { display: inline-flex; align-items: center; }
}
/* Step 3: + extra marks -> menu (only Paragraaf, vet, cursief stay inline) */
@container composer (max-width: 480px) {
  .iMarks { display: none; }
  .mMarks,
  .dBlock { display: block; }
}

/* Menu items keep NLDD's own body-md. This used to remap
   --primitives-font-body-md-regular-tight to pull the list down to the
   composer's 16px; the composer is on the 18px base now, so the remap would
   only reintroduce a mismatch - and redefining an NLDD primitive is exactly
   what the design system asks you not to do. */
</style>
