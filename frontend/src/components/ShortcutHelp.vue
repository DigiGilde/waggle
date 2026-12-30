<!--
  Keyboard-shortcut reference, opened with `?` or via the menu. A centered Modal
  listing the app-global shortcuts and the message-editor shortcuts.
-->
<script setup lang="ts">
import { computed } from 'vue';

import {
  isGroupDead, isRowDead, keyGroupLabel, keyGroupsFor, shortcutsEnabled, shortcutsUnknown, SHORTCUTS,
  type ShortcutDef, type ShortcutGroup,
} from '../lib/shortcuts';
import { useShortcutHelp } from '../stores/shortcutHelp';
import Modal from './Modal.vue';

const { isOpen, close } = useShortcutHelp();

// Render order and headings; 'algemeen' opens the dialog without a heading.
const GROUPS: { key: ShortcutGroup; heading: string | null }[] = [
  { key: 'algemeen', heading: null },
  { key: 'navigatie', heading: 'Navigatie' },
  { key: 'item', heading: 'Op het item met focus' },
  { key: 'kaart', heading: 'In een geopende kaart' },
  { key: 'editor', heading: 'In een tekstveld' },
];

// Where a row works, when that is narrower than its group: printed beside the
// label so one row can say it without earning a group of its own.
const SCOPE_LABEL: Record<'kaart' | 'postvak', string> = {
  kaart: '(alleen Nog te doen en Leeslijst)',
  postvak: '(alleen Postvak en Meelezen)',
};

function rowsFor(group: ShortcutGroup): ShortcutDef[] {
  return SHORTCUTS.filter((s) => s.group === group);
}

const switchedOff = computed(() => !shortcutsEnabled.value && !shortcutsUnknown.value);

// Row-level: dims the label too, only when NO way of pressing it still works.
function rowDead(s: ShortcutDef): boolean {
  return switchedOff.value && isRowDead(s);
}

// Group-level: a single key group (e.g. the 'k' half of '↓'/'k' alias) can be
// dead while its row stays alive through another group.
function groupDead(group: string[]): boolean {
  return switchedOff.value && isGroupDead(group);
}
</script>

<template>
  <Modal
    v-if="isOpen"
    title="Sneltoetsen"
    labelledby="shortcut-help-title"
    size="sm"
    @close="close"
  >
    <nldd-banner
      v-if="shortcutsUnknown"
      variant="accent"
      size="sm"
      text="Sneltoetsen met lettertoetsen werken zodra je instellingen geladen zijn."
      :class="$style.notice"
    />
    <nldd-banner
      v-else-if="switchedOff"
      variant="accent"
      size="sm"
      text="Sneltoetsen met lettertoetsen staan uit. Zet ze aan bij Instellingen > Voorkeuren."
      :class="$style.notice"
    />
    <!-- One grid for both groups so every label lines up on the same axis: the
         key column is sized once, to the widest key combo across all rows. -->
    <div :class="$style.grid">
      <template
        v-for="g in GROUPS"
        :key="g.key"
      >
        <nldd-title
          v-if="g.heading"
          size="display-5"
          :class="$style.heading"
        >
          <h3>{{ g.heading }}</h3>
        </nldd-title>
        <template
          v-for="s in rowsFor(g.key)"
          :key="s.label"
        >
          <span :class="[$style.keys, rowDead(s) && $style.dead]">
            <template v-if="s.chord">
              <nldd-keyboard-shortcut
                :keys="keyGroupLabel([s.chord])"
                size="sm"
                always-visible
              />
              <span
                :class="$style.sep"
                aria-hidden="true"
              >daarna</span>
            </template>
            <template
              v-for="(grp, gi) in keyGroupsFor(s)"
              :key="gi"
            >
              <span
                v-if="gi > 0"
                :class="$style.sep"
                aria-hidden="true"
              >of</span>
              <nldd-keyboard-shortcut
                :keys="keyGroupLabel(grp)"
                size="sm"
                always-visible
                :class="!rowDead(s) && groupDead(grp) && $style.dead"
              />
              <span
                v-if="!rowDead(s) && groupDead(grp)"
                :class="$style.deadTag"
              > (uit)</span>
            </template>
          </span>
          <!-- The space before the scope tag is interpolated: written as plain
               text ahead of an interpolation, the compiler's whitespace
               condensing eats it and the row reads "plannen(alleen ...)". The
               "(uit)" tag below is static text, which keeps its space. -->
          <span :class="rowDead(s) && $style.dead">
            {{ s.label }}<span
              v-if="s.appliesTo"
            >{{ ' ' }}{{ SCOPE_LABEL[s.appliesTo] }}</span><span
              v-if="rowDead(s)"
              :class="$style.deadTag"
            > (uit)</span>
          </span>
        </template>
      </template>
    </div>
  </Modal>
</template>

<style module>
.notice {
  margin-bottom: var(--primitives-space-16);
}

.grid {
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: center;
  gap: var(--primitives-space-8) var(--primitives-space-16);
}

.keys {
  display: inline-flex;
  align-items: center;
  gap: var(--primitives-space-4);
}

.sep {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
}

/* Dimmed AND labelled with "(uit)" text - never color alone (WCAG 1.4.1). */
.dead {
  opacity: 0.5;
}

.deadTag {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
}

.heading {
  grid-column: 1 / -1;
  margin: var(--primitives-space-12) 0 0;
}
</style>
