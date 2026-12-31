<!--
  Composer formatting toolbar, built on NLDD primitives (nldd-icon-button,
  nldd-menu). The button set is data in composerCommands.ts; the commands
  themselves live on the editor element (WaggleTextEditor.runFormat).

  Layout: [Paragraaf/Kop ▾] | [vet cursief strike code] | [lijsten takenlijst
  in/uitspringen | citaat codeblok] | [link bijlage emoji]. On narrow widths the groups collapse one at
  a time into a "..." (Meer) menu via a container query.

  Link and emoji emit to the parent; the paperclip calls `onAttach`, whose
  presence is also what renders it. Underline and highlight appear only with
  `notesMarks` - Mattermost renders neither.
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';

import {
  FORMAT_ITEMS,
  HEADING_LEVELS,
  INSERT_ITEMS,
  OVERFLOW_FORMAT_ITEMS,
  PRIMARY_FORMAT_ITEMS,
  type BlockLevel,
} from './composerCommands';
import { shortcutFor, type ShortcutId } from '../../lib/shortcuts';
import { menuItemValue } from '../../lib/nlddMenu';
import type { WaggleTextEditor } from './nldd/WaggleTextEditor';

/** FORMAT_ITEMS keys -> the keys the editor reports in its state.active. */
const STATE_KEY: Record<string, string> = {
  bold: 'bold',
  italic: 'italic',
  strike: 'strikethrough',
  code: 'inlineCode',
  bulletList: 'bulletList',
  orderedList: 'orderedList',
  blockquote: 'quote',
  codeBlock: 'codeBlock',
};

const props = withDefaults(
  defineProps<{
    editor: WaggleTextEditor | null;
    /** Handles the paperclip, and decides whether there is one: notes have no upload target and pass nothing. */
    onAttach?: (() => void) | null;
    /** Underline and highlight; the same flag the editor's `notesMarks` compartment reads. */
    notesMarks?: boolean;
  }>(),
  {
    onAttach: null,
    notesMarks: false,
  },
);
const emit = defineEmits<{
  (e: 'open-link'): void;
  (e: 'open-emoji'): void;
}>();

// Overflow groups, collapsed one at a time as the composer narrows (progressive
// overflow): insert first, then quote/codeblock, nesting, the lists and the extra
// marks.
const MARK_KEYS = new Set(['strike', 'code']);
const OVERFLOW_MARKS = OVERFLOW_FORMAT_ITEMS.filter((i) => MARK_KEYS.has(i.key));
const OVERFLOW_BLOCKS = OVERFLOW_FORMAT_ITEMS.filter((i) => !MARK_KEYS.has(i.key));
// The list-type blocks group with the task-list; quote/codeblock sit past a divider.
const BLOCK_LIST_KEYS = new Set(['bulletList', 'orderedList']);
const OVERFLOW_LIST_BLOCKS = OVERFLOW_BLOCKS.filter((i) => BLOCK_LIST_KEYS.has(i.key));
const OVERFLOW_OTHER_BLOCKS = OVERFLOW_BLOCKS.filter((i) => !BLOCK_LIST_KEYS.has(i.key));

const INSERT_KEYS = new Set<string>(['link', 'attach', 'emoji']);

const insertItems = computed(() =>
  props.onAttach ? INSERT_ITEMS : INSERT_ITEMS.filter((i) => i.key !== 'attach'),
);

function onInsert(key: string): void {
  if (key === 'link') emit('open-link');
  else if (key === 'attach') props.onAttach?.();
  else if (key === 'emoji') emit('open-emoji');
}

// Active state is not reactive; recompute on every change
// into refs the template tracks.
const activeMarks = ref<Set<string>>(new Set());
const headingLevel = ref<BlockLevel>(0);
const todoActive = ref(false);
const underlineActive = ref(false);
const highlightActive = ref(false);
const canIndent = ref(false);
const canOutdent = ref(false);
function recompute() {
  const e = props.editor;
  if (!e) {
    activeMarks.value = new Set();
    headingLevel.value = 0;
    todoActive.value = underlineActive.value = highlightActive.value = false;
    canIndent.value = canOutdent.value = false;
    return;
  }
  const active = e.getState().active as unknown as Record<string, boolean | number>;
  activeMarks.value = new Set(
    FORMAT_ITEMS.map((i) => i.key).filter((key) => active[STATE_KEY[key]]),
  );
  headingLevel.value = (active.heading ?? 0) as BlockLevel;
  todoActive.value = e.isTaskLine();
  // A task line is a bullet list in markdown, so the editor reports both. Two
  // lit buttons would read as two constructs on one line.
  if (todoActive.value) activeMarks.value.delete('bulletList');
  underlineActive.value = e.isUnderlineActive();
  highlightActive.value = e.isHighlightActive();
  const state = e.getState();
  canIndent.value = state.canIndent;
  canOutdent.value = state.canOutdent;
}

function toggleTodo(): void {
  props.editor?.toggleTaskLine();
}
function indent(): void {
  props.editor?.indent();
}
function outdent(): void {
  props.editor?.outdent();
}
function toggleUnderline(): void {
  props.editor?.toggleUnderline();
}
function toggleHighlight(): void {
  props.editor?.toggleHighlight();
}

let unsubscribe: (() => void) | null = null;
watch(
  () => props.editor,
  (e) => {
    unsubscribe?.();
    if (e) {
      e.addEventListener('state-change', recompute);
      unsubscribe = () => e.removeEventListener('state-change', recompute);
    } else {
      unsubscribe = null;
    }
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

function hintFor(id: ShortcutId | undefined): string {
  return id ? shortcutFor(id) : '';
}

function onFormat(key: string): void {
  props.editor?.runFormat(key);
}

// Both menus sit in their button's `popup` slot, so opening, anchoring,
// closing and the aria-haspopup/aria-expanded pair are the component's job.
// nldd-menu also closes itself on `select` (it collapses its own chain), which
// is why neither handler below hides anything.

function onHeadingSelect(e: Event): void {
  const value = menuItemValue(e);
  if (value === null) return;
  props.editor?.setHeading(Number(value) as BlockLevel);
}

function onMoreSelect(e: Event): void {
  const value = menuItemValue(e);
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
  unsubscribe?.();
});
</script>

<template>
  <div
    :class="[$style.toolbar, notesMarks ? $style.vNotes : $style.vPlain]"
    role="toolbar"
    aria-label="Opmaak"
  >
    <!-- Paragraaf / Kop dropdown. `expandable` supplies the chevron. -->
    <nldd-button
      appearance="neutral-transparent"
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

    <!-- Vet, cursief: the last group to collapse, on a phone -->
    <span :class="$style.iPrimary">
      <span
        :class="$style.divider"
        aria-hidden="true"
      />
      <nldd-icon-button
        v-for="item in PRIMARY_FORMAT_ITEMS"
        :key="item.key"
        :icon="item.icon"
        :text="item.label"
        :accessible-label="item.label"
        size="sm"
        :appearance="variantFor(item.key)"
        :data-testid="`fmt-${item.key}`"
        :disabled="!editor"
        :shortcut="hintFor(item.shortcut)"
        @click="onFormat(item.key)"
      />
    </span>

    <!-- Inline group: extra marks (underline, strike, code, highlight). Part of
         the inline-mark block with vet/cursief, so no leading divider here. -->
    <span :class="$style.iMarks">
      <nldd-icon-button
        v-if="notesMarks"
        icon="underlined"
        text="Onderstrepen"
        accessible-label="Onderstrepen"
        size="sm"
        :appearance="underlineActive ? 'neutral-tinted' : 'neutral-transparent'"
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
        :appearance="variantFor(item.key)"
        :data-testid="`fmt-${item.key}`"
        :disabled="!editor"
        :shortcut="hintFor(item.shortcut)"
        @click="onFormat(item.key)"
      />
      <nldd-icon-button
        v-if="notesMarks"
        icon="highlighter"
        text="Markeren"
        accessible-label="Markeren"
        size="sm"
        :appearance="highlightActive ? 'neutral-tinted' : 'neutral-transparent'"
        data-testid="fmt-highlight"
        :disabled="!editor"
        @click="toggleHighlight"
      />
    </span>

    <!-- Inline group: lists (opsomming, genummerd, takenlijst) -->
    <span :class="$style.iLists">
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
        :appearance="variantFor(item.key)"
        :data-testid="`fmt-${item.key}`"
        :disabled="!editor"
        :shortcut="hintFor(item.shortcut)"
        @click="onFormat(item.key)"
      />
      <nldd-icon-button
        icon="checkbox-list"
        text="Takenlijst"
        accessible-label="Takenlijst"
        size="sm"
        :appearance="todoActive ? 'neutral-tinted' : 'neutral-transparent'"
        data-testid="fmt-todo"
        :disabled="!editor"
        @click="toggleTodo"
      />
    </span>

    <!-- Inline group: nesting. Not in the menu: it only moves an existing item. -->
    <span :class="$style.iNesting">
      <!-- Disabled where the element says nesting is impossible - the first
           item of a list cannot nest, and a plain line has nothing to nest. -->
      <nldd-icon-button
        icon="indent-increase"
        text="Inspringen"
        accessible-label="Lijstitem laten inspringen"
        size="sm"
        appearance="neutral-transparent"
        data-testid="fmt-indent"
        :disabled="!editor || !canIndent"
        @click="indent"
      />
      <nldd-icon-button
        icon="indent-decrease"
        text="Uitspringen"
        accessible-label="Lijstitem laten uitspringen"
        size="sm"
        appearance="neutral-transparent"
        data-testid="fmt-outdent"
        :disabled="!editor || !canOutdent"
        @click="outdent"
      />
    </span>

    <!-- Inline group: citaat, codeblok -->
    <span :class="$style.iQuote">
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
        :appearance="variantFor(item.key)"
        :data-testid="`fmt-${item.key}`"
        :disabled="!editor"
        :shortcut="hintFor(item.shortcut)"
        @click="onFormat(item.key)"
      />
    </span>

    <!-- Inline group: insert actions (link, bijlage, emoji). Collapses first. -->
    <span :class="$style.iInsert">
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
        appearance="neutral-transparent"
        :data-testid="`fmt-${item.key}`"
        :disabled="item.key !== 'attach' && !editor"
        :shortcut="hintFor(item.shortcut)"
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
        appearance="neutral-transparent"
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
            v-for="item in PRIMARY_FORMAT_ITEMS"
            :key="item.key"
            :class="$style.mPrimary"
            :value="item.key"
            :text="item.label"
            :icon="item.icon"
          />
          <nldd-menu-item
            v-if="notesMarks"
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
            v-if="notesMarks"
            :class="$style.mMarks"
            value="highlight"
            text="Markeren"
            icon="highlighter"
          />
          <nldd-menu-divider :class="$style.dBlock" />
          <nldd-menu-item
            v-for="item in OVERFLOW_LIST_BLOCKS"
            :key="item.key"
            :class="$style.mLists"
            :value="item.key"
            :text="item.label"
            :icon="item.icon"
          />
          <nldd-menu-item
            :class="$style.mLists"
            value="todo"
            text="Takenlijst"
            icon="checkbox-list"
          />
          <nldd-menu-item
            v-for="item in OVERFLOW_OTHER_BLOCKS"
            :key="item.key"
            :class="$style.mQuote"
            :value="item.key"
            :text="item.label"
            :icon="item.icon"
          />
          <nldd-menu-divider :class="$style.dInsert" />
          <nldd-menu-item
            v-for="item in insertItems"
            :key="item.key"
            :class="$style.mInsert"
            :value="item.key"
            :text="item.label"
            :icon="item.icon"
          />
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

/* Progressive overflow. As the toolbar narrows, each inline group and its
   matching menu items flip at the same breakpoint, so an item is never in both
   places. The menu dividers appear only when both adjacent groups are present. */
.iPrimary,
.iMarks,
.iLists,
.iNesting,
.iQuote,
.iInsert { display: contents; }
.moreWrap { display: none; }
.mPrimary,
.mMarks,
.mLists,
.mQuote,
.mInsert,
.dBlock,
.dInsert { display: none; }

/* The widths below are the space the toolbar itself has (container =
   .composer-toolbar-slot in base.css), not the footer's: the send button is
   already subtracted.

   Each number is the measured width the inline set needs plus a few px, so a
   group leaves before its last button can wrap. Measured in Chromium:

     set                        .vPlain   .vNotes
     everything                   640px     675px
     minus insert                 560px     630px
     and minus quote              480px     550px
     and minus nesting            410px     480px
     and minus lists              295px     365px
     and minus marks              225px     225px
     Paragraaf and Meer only      ~145px    ~145px

   Two scales because the notes editor swaps the paperclip for underline and
   highlight, which puts it ~35px wider at every step. Keeping one scale would
   collapse the block group of a reply composer 70px early - visible as a wide
   toolbar holding three buttons.

   Selectors are variant-scoped (specificity 0,2,0) so they beat the generic
   rules above regardless of source order. */

/* Step 1: insert group -> menu */
@container composer (max-width: 646px) {
  .vPlain .iInsert { display: none; }
  .vPlain .mInsert { display: block; }
  .vPlain .moreWrap { display: inline-flex; align-items: center; }
}
@container composer (max-width: 684px) {
  .vNotes .iInsert { display: none; }
  .vNotes .mInsert { display: block; }
  .vNotes .moreWrap { display: inline-flex; align-items: center; }
}

/* Step 2: + quote, code block -> menu */
@container composer (max-width: 570px) {
  .vPlain .iQuote { display: none; }
  .vPlain .mQuote,
  .vPlain .dInsert { display: block; }
}
@container composer (max-width: 642px) {
  .vNotes .iQuote { display: none; }
  .vNotes .mQuote,
  .vNotes .dInsert { display: block; }
}

/* Step 3: + nesting, which has no menu item */
@container composer (max-width: 490px) {
  .vPlain .iNesting { display: none; }
}
@container composer (max-width: 560px) {
  .vNotes .iNesting { display: none; }
}

/* Step 4: + lists -> menu */
@container composer (max-width: 420px) {
  .vPlain .iLists { display: none; }
  .vPlain .mLists { display: block; }
}
@container composer (max-width: 490px) {
  .vNotes .iLists { display: none; }
  .vNotes .mLists { display: block; }
}

/* Step 5: + extra marks -> menu (only Paragraaf, vet, cursief stay inline) */
@container composer (max-width: 308px) {
  .vPlain .iMarks { display: none; }
  .vPlain .mMarks,
  .vPlain .dBlock { display: block; }
}
@container composer (max-width: 380px) {
  .vNotes .iMarks { display: none; }
  .vNotes .mMarks,
  .vNotes .dBlock { display: block; }
}

/* Step 6: + vet, cursief -> menu. A phone: only Paragraaf and Meer stay, so the
   toolbar keeps one line next to the send button. 17px over the measured width,
   because "Paragraaf" is wider in the system font of Linux than on a Mac. */
@container composer (max-width: 242px) {
  .vPlain .iPrimary,
  .vNotes .iPrimary { display: none; }
  .vPlain .mPrimary,
  .vNotes .mPrimary { display: block; }
}
</style>
