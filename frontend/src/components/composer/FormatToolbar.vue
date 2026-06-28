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
    /** Show the link/bijlage/emoji insert group (composer). Off for notes. */
    showInsert?: boolean;
    /** Show the takenlijst (task-list) toggle. On for notes (tasks enabled). */
    showTodo?: boolean;
    /** Show the underline mark toggle (notes-only). */
    showUnderline?: boolean;
    /** Show the highlight mark toggle (notes-only). */
    showHighlight?: boolean;
  }>(),
  { showInsert: true, showTodo: false, showUnderline: false, showHighlight: false },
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

// Insert actions (open a popover / file picker) rather than editor toggles.
// They sit inline on wide screens and collapse into the "Meer" menu on narrow.
const INSERT_ITEMS = [
  { key: 'link', icon: 'link', label: 'Link', accessible: 'Link toevoegen' },
  { key: 'attach', icon: 'paperclip', label: 'Bijlage', accessible: 'Bijlage toevoegen' },
  { key: 'emoji', icon: 'face-smiling', label: 'Emoji', accessible: 'Emoji toevoegen' },
] as const;
const INSERT_KEYS = new Set<string>(['link', 'attach', 'emoji']);

function onInsert(key: string): void {
  if (key === 'link') emit('open-link');
  else if (key === 'attach') emit('attach');
  else if (key === 'emoji') emit('open-emoji');
}

// Material "border_color" path — NLDD has no highlight/marker icon yet (#134).
const HIGHLIGHT_PATH =
  'M15.6 5.29l3.11 3.11-9.2 9.2H6.4v-3.11l9.2-9.2zM18.71 2.18a1 1 0 0 0-1.41 0l-1.46 1.46 3.11 3.11 1.46-1.46a1 1 0 0 0 0-1.41l-1.7-1.7zM4 20h16v2H4z';

// Material "format_strikethrough" path — NLDD has no strikethrough icon.
const STRIKE_PATH =
  'M7.24 8.75c-.26-.48-.39-1.03-.39-1.67 0-.61.13-1.16.4-1.67.26-.51.63-.94 1.11-1.29.48-.35 1.05-.63 1.7-.83.66-.19 1.39-.29 2.18-.29.81 0 1.54.11 2.21.34.66.22 1.23.54 1.69.94.47.4.83.88 1.08 1.43.25.55.38 1.15.38 1.81h-3.01c0-.31-.05-.59-.15-.85-.09-.27-.24-.49-.44-.68-.2-.19-.45-.33-.75-.44-.3-.1-.66-.16-1.06-.16-.39 0-.74.04-1.03.13s-.53.21-.72.36c-.19.16-.34.34-.44.55-.1.21-.15.43-.15.66 0 .48.25.88.74 1.21.38.25.77.48 1.41.7H7.39c-.05-.08-.1-.16-.15-.24zM21 12v-2H3v2h9.62c.18.07.4.14.55.2.37.17.66.34.87.51.21.17.35.36.43.57.07.2.11.43.11.69 0 .23-.05.45-.14.66-.09.2-.23.38-.42.53-.19.15-.42.26-.71.35-.29.08-.63.13-1.01.13-.43 0-.83-.04-1.18-.13s-.66-.23-.91-.42c-.25-.19-.45-.44-.59-.75-.14-.31-.25-.76-.25-1.21H6.4c0 .55.08 1.13.24 1.58.16.45.37.85.65 1.21.28.35.6.66.98.92.37.26.78.48 1.22.65.44.17.9.3 1.38.39.48.08.96.13 1.44.13.8 0 1.53-.09 2.18-.28s1.21-.45 1.67-.79c.46-.34.82-.77 1.07-1.27s.38-1.07.38-1.71c0-.6-.1-1.14-.31-1.61-.05-.11-.11-.23-.17-.33H21z';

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
      :text="item.label"
      :accessible-label="item.label"
      size="sm"
      :variant="variantFor(item.key)"
      :data-testid="`fmt-${item.key}`"
      :disabled="!editor"
      @click="onFormat(item.key)"
    >
      <nldd-icon
        slot="icon"
        :name="item.icon"
        size="16"
      />
    </nldd-icon-button>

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
        :icon="item.customIcon ? undefined : item.icon"
        :text="item.label"
        :accessible-label="item.label"
        size="sm"
        :variant="variantFor(item.key)"
        :data-testid="`fmt-${item.key}`"
        :disabled="!editor"
        @click="onFormat(item.key)"
      >
        <svg
          v-if="item.customIcon === 'strike'"
          slot="icon"
          :class="$style.strikeIcon"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path
            fill="currentColor"
            :d="STRIKE_PATH"
          />
        </svg>
      </nldd-icon-button>
      <nldd-icon-button
        v-if="showHighlight"
        text="Markeren"
        accessible-label="Markeren"
        size="sm"
        :variant="highlightActive ? 'neutral-tinted' : 'neutral-transparent'"
        data-testid="fmt-highlight"
        :disabled="!editor"
        @click="toggleHighlight"
      >
        <svg
          slot="icon"
          :class="$style.strikeIcon"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path
            fill="currentColor"
            :d="HIGHLIGHT_PATH"
          />
        </svg>
      </nldd-icon-button>
    </span>

    <!-- Inline group: block formats (lijsten, citaat, codeblok) -->
    <span :class="$style.iBlock">
      <span
        :class="$style.divider"
        aria-hidden="true"
      />
      <nldd-icon-button
        v-for="item in OVERFLOW_BLOCKS"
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
        v-for="item in INSERT_ITEMS"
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
         are text-only (aligned; strike has no NLDD icon) and reveal per group at
         the same widths their inline buttons hide. -->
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
          :class="[$style.mMarks, item.customIcon ? $style.noIcon : '']"
          :value="item.key"
          :text="item.label"
          :icon="item.customIcon ? undefined : item.icon"
        />
        <nldd-menu-item
          v-if="showHighlight"
          :class="[$style.mMarks, $style.noIcon]"
          value="highlight"
          text="Markeren"
        />
        <nldd-menu-divider :class="$style.dBlock" />
        <nldd-menu-item
          v-for="item in OVERFLOW_BLOCKS"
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
        <template v-if="showInsert">
          <nldd-menu-divider :class="$style.dInsert" />
          <nldd-menu-item
            v-for="item in INSERT_ITEMS"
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

/* Strikethrough has no NLDD icon, so it's a slotted SVG. Its glyph is lighter
   than bold/italic, so it carries a touch more size; nudge down to optically
   centre the bar (its viewBox sits slightly high). */
.strikeIcon {
  display: block;
  width: 18px;
  height: 18px;
  margin: auto;
  transform: translateY(0.5px);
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

/* "Doorhalen" (strike) has no NLDD icon, so reserve the icon column (24px cell +
   gap) so its text lines up with the icon-bearing items. */
.noIcon {
  padding-left: 28px;
}
</style>
