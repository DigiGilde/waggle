<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';

import { shortcutKey } from '../../lib/shortcuts';
import { useSearchOverlay } from '../../stores/searchOverlay';

const props = defineProps<{
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label: string;
}>();

const overlay = useSearchOverlay();
const inputRef = ref<HTMLInputElement | null>(null);

watch(
  () => overlay.isOpen.value,
  async (open) => {
    if (!open) return;
    await nextTick();
    inputRef.value?.focus();
    inputRef.value?.select?.();
  },
  { immediate: true },
);

function close() {
  // Unconditional: `value` may still trail a term the parent has not applied yet.
  props.onChange('');
  overlay.close();
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault();
    close();
  }
}
</script>

<template>
  <div
    v-if="overlay.isOpen.value"
    :class="['page-column', $style.row]"
    role="search"
  >
    <div :class="$style.field">
      <nldd-icon
        icon="magnifier"
        :class="$style.icon"
        size="16"
        aria-hidden="true"
      />
      <input
        ref="inputRef"
        type="search"
        :class="$style.input"
        :placeholder="placeholder"
        :value="value"
        :aria-label="label"
        :aria-keyshortcuts="shortcutKey('search')"
        @input="onChange(($event.target as HTMLInputElement).value)"
        @keydown="onKeyDown"
      >
      <button
        type="button"
        :class="$style.clear"
        aria-label="Zoeken sluiten"
        @click="close"
      >
        <nldd-icon
          icon="dismiss"
          size="16"
          aria-hidden="true"
        />
      </button>
    </div>
  </div>
</template>

<style module>
.row {
  position: sticky;
  top: 0;
  z-index: 2;
  padding-block: var(--primitives-space-8);
  background: var(--semantics-surfaces-base-background-color);
}

.field {
  position: relative;
  display: flex;
  align-items: center;
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-sm);
  background: var(--semantics-surfaces-base-background-color);
  transition: border-color var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default);
}
.field:focus-within {
  border-color: var(--semantics-links-color);
  /* The ring goes on the wrapper: that is what reads as "the search box", and
   * the inner input deliberately draws no focus of its own. */
  outline: var(--semantics-focus-ring-outline);
  outline-offset: var(--semantics-focus-ring-outline-offset);
  box-shadow: var(--semantics-focus-ring-box-shadow);
}

.icon {
  position: absolute;
  left: var(--primitives-space-12);
  top: 50%;
  transform: translateY(-50%);
  color: var(--semantics-content-secondary-color);
  pointer-events: none;
}

.input {
  flex: 1;
  min-width: 0;
  /* Padding-left clears the search-icon (16px + 2× space-3); padding-right
   * clears the clear-button (14px icon + 2× space-2 padding). */
  padding: var(--primitives-space-8) calc(var(--primitives-space-8) * 2 + 14px) var(--primitives-space-8) calc(var(--primitives-space-12) * 2 + 16px);
  border: 0;
  background: transparent;
  color: var(--semantics-content-color);
  font: inherit;
  /* Focus shows on .field. Clear both halves of the global :focus-visible rule -
   * dropping only the outline leaves its box-shadow as a halo with no ring. */
  outline: none;
  box-shadow: none;
}
.input::-webkit-search-cancel-button { display: none; }

.clear {
  position: absolute;
  right: var(--primitives-space-8);
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: 0;
  padding: var(--primitives-space-4);
  border-radius: var(--primitives-corner-radius-xs);
  color: var(--semantics-content-secondary-color);
  --context-content-color: var(--semantics-content-secondary-color);
}
.clear:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
  --context-content-color: var(--semantics-content-color);
}

</style>
