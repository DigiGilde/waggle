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
import { computed, onBeforeUnmount, onMounted, ref, toRaw, watch } from 'vue';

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

function variantFor(key: string): string {
  return activeMarks.value.has(key) ? 'neutral-tinted' : 'neutral-transparent';
}

function onFormat(key: string): void {
  const e = raw();
  if (e) runFormat(e, key);
}

// --- nldd-menu open/close (same pattern as TopNav), shared by both menus ---
type NlddMenu = HTMLElement & {
  anchorElement: Element | null;
  showPopover: () => void;
  hidePopover: () => void;
};

const headingTriggerRef = ref<HTMLButtonElement | null>(null);
const headingMenuRef = ref<NlddMenu | null>(null);
const headingOpen = ref(false);
const moreTriggerRef = ref<HTMLButtonElement | null>(null);
const moreMenuRef = ref<NlddMenu | null>(null);
const moreOpen = ref(false);

function openMenu(menu: NlddMenu | null, trigger: HTMLElement | null, isOpen: boolean): void {
  if (!menu || !trigger) return;
  if (isOpen) menu.hidePopover();
  else {
    menu.anchorElement = trigger;
    menu.showPopover();
  }
}

function onHeadingSelect(e: Event): void {
  const value = (e.target as HTMLElement | null)?.getAttribute('value');
  if (value === null || value === undefined) return;
  const editor = raw();
  if (editor) setBlockLevel(editor, Number(value) as BlockLevel);
  headingMenuRef.value?.hidePopover();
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
    // Inserts open another surface (link-bar/picker), so close the menu first.
    moreMenuRef.value?.hidePopover();
    onInsert(value);
  } else {
    onFormat(value);
    // leave the menu open so several formats can be toggled in a row
  }
}

function onHeadingToggle(e: Event) { headingOpen.value = (e as ToggleEvent).newState === 'open'; }
function onMoreToggle(e: Event) { moreOpen.value = (e as ToggleEvent).newState === 'open'; }

onMounted(() => {
  headingMenuRef.value?.addEventListener('toggle', onHeadingToggle);
  moreMenuRef.value?.addEventListener('toggle', onMoreToggle);
});
onBeforeUnmount(() => {
  headingMenuRef.value?.removeEventListener('toggle', onHeadingToggle);
  moreMenuRef.value?.removeEventListener('toggle', onMoreToggle);
  raw()?.off('transaction', recompute);
});
</script>

<template>
  <div
    :class="[$style.toolbar, showInsert ? '' : $style.noInsert]"
    role="toolbar"
    aria-label="Opmaak"
  >
    <!-- Paragraaf / Kop dropdown -->
    <button
      ref="headingTriggerRef"
      type="button"
      :class="$style.heading"
      aria-haspopup="menu"
      :aria-expanded="headingOpen"
      :disabled="!editor"
      data-testid="fmt-heading"
      @click="openMenu(headingMenuRef, headingTriggerRef, headingOpen)"
    >
      <span>{{ headingLabel }}</span>
      <nldd-icon
        name="chevron-down"
        size="sm"
        aria-hidden="true"
      />
    </button>
    <nldd-menu
      ref="headingMenuRef"
      class="composer-fmt-menu"
      placement="bottom-start"
      width="180px"
      @select="onHeadingSelect"
    >
      <nldd-menu-item
        value="0"
        text="Paragraaf"
        type="radio"
        :selected="headingLevel === 0"
      />
      <nldd-menu-item
        v-for="l in HEADING_LEVELS"
        :key="l"
        :value="String(l)"
        :text="`Kop ${l}`"
        type="radio"
        :selected="headingLevel === l"
      />
    </nldd-menu>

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
      <button
        ref="moreTriggerRef"
        type="button"
        :class="$style.moreBtn"
        aria-haspopup="menu"
        :aria-expanded="moreOpen"
        aria-label="Meer opmaak"
        :disabled="!editor"
        data-testid="fmt-more"
        @click="openMenu(moreMenuRef, moreTriggerRef, moreOpen)"
      >
        <nldd-icon
          name="ellipsis"
          size="sm"
          aria-hidden="true"
        />
      </button>
      <nldd-menu
        ref="moreMenuRef"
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
  margin: 0 var(--space-1);
  background: var(--semantics-dividers-color);
}

.heading {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: 1.75rem;
  padding: 0 var(--space-1) 0 var(--space-2);
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--semantics-content-color);
  font-size: var(--text-base);
  /* No pointer: matches NLDD's button convention (icon-buttons don't use one). */
  cursor: default;
  white-space: nowrap;
}

.heading:hover:not(:disabled) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
}

.heading:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.moreBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--semantics-content-secondary-color);
  cursor: default;
}
.moreBtn:hover:not(:disabled) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
}
.moreBtn:disabled { opacity: 0.5; cursor: not-allowed; }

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

/* Menu items render at NLDD body-md (18px). The menu relocates out of the
   toolbar (popover escaping the modal clip), so target it with a global class.
   Custom properties cross the shadow boundary; remapping the body-md token plus
   an explicit host font-size brings the lists to the composer's own text size. */
:global(.composer-fmt-menu),
:global(.composer-fmt-menu nldd-menu-item) {
  --primitives-font-body-md-regular-tight: 400 var(--text-base) / 1.4 var(--font-sans);
  font-size: var(--text-base);
}
</style>
