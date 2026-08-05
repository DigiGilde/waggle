<!--
  Keyboard-shortcut reference, opened with `?` or via the menu. A centered Modal
  listing the app-global shortcuts and the message-editor shortcuts.
-->
<script setup lang="ts">
import { useShortcutHelp } from '../stores/shortcutHelp';
import Modal from './Modal.vue';

const { isOpen, close } = useShortcutHelp();

// Show the real modifier for this platform, not a "Ctrl/Cmd" catch-all: the app
// knows which OS the user is on.
const isMac =
  typeof navigator !== 'undefined' &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || '');
const mod = isMac ? '⌘' : 'Ctrl';

interface Shortcut {
  keys: string[];
  label: string;
}

const GENERAL: Shortcut[] = [
  { keys: ['/'], label: 'Zoeken' },
  { keys: ['c'], label: 'Nieuw bericht opstellen' },
  { keys: ['?'], label: 'Deze sneltoetsen tonen' },
  { keys: ['Esc'], label: 'Sluiten' },
];

const EDITOR: Shortcut[] = [
  { keys: [mod, 'Enter'], label: 'Bericht verzenden' },
  { keys: [mod, 'K'], label: 'Link invoegen' },
];
</script>

<template>
  <Modal
    v-if="isOpen"
    title="Sneltoetsen"
    labelledby="shortcut-help-title"
    size="sm"
    @close="close"
  >
    <!-- One grid for both groups so every label lines up on the same axis: the
         key column is sized once, to the widest key combo across all rows. -->
    <div :class="$style.grid">
      <template
        v-for="s in GENERAL"
        :key="s.label"
      >
        <span :class="$style.keys">
          <kbd
            v-for="k in s.keys"
            :key="k"
            :class="$style.kbd"
          >{{ k }}</kbd>
        </span>
        <span :class="$style.label">{{ s.label }}</span>
      </template>

      <h3 :class="$style.heading">Nieuwe berichten en antwoorden</h3>

      <template
        v-for="s in EDITOR"
        :key="s.label"
      >
        <span :class="$style.keys">
          <kbd
            v-for="k in s.keys"
            :key="k"
            :class="$style.kbd"
          >{{ k }}</kbd>
        </span>
        <span :class="$style.label">{{ s.label }}</span>
      </template>
    </div>
  </Modal>
</template>

<style module>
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

.kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.75rem;
  height: 1.75rem;
  box-sizing: border-box;
  padding: 0 var(--primitives-space-8);
  font-family: var(--font-mono);
  font-size: var(--primitives-font-size-80);
  line-height: 1;
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-xs);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
}

.label {
  color: var(--semantics-content-color);
}

.heading {
  grid-column: 1 / -1;
  margin: var(--primitives-space-12) 0 0;
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
  font-weight: var(--primitives-font-weight-body-medium);
}
</style>
