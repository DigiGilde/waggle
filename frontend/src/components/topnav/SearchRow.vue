<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';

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
  if (props.value) props.onChange('');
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
  <div v-if="overlay.isOpen.value" :class="$style.row" role="search">
    <div :class="$style.field">
      <nldd-icon name="magnifier" :class="$style.icon" size="md" aria-hidden="true" />
      <input
        ref="inputRef"
        type="search"
        :class="$style.input"
        :placeholder="placeholder"
        :value="value"
        :aria-label="label"
        aria-keyshortcuts="/"
        @input="onChange(($event.target as HTMLInputElement).value)"
        @keydown="onKeyDown"
      />
      <button
        type="button"
        :class="$style.clear"
        aria-label="Zoeken sluiten"
        @click="close"
      >
        <nldd-icon name="dismiss" size="sm" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>

<style module>
.row {
  position: sticky;
  top: 0;
  z-index: 2;
  /* Align with the page-body's max-width + horizontal padding so the field
   * spans the same column as the content underneath. */
  width: 100%;
  max-width: 60rem;
  margin: 0 auto;
  padding: var(--space-2) var(--space-6);
  background: var(--semantics-surfaces-background-color);
}

.field {
  position: relative;
  display: flex;
  align-items: center;
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-md);
  background: var(--semantics-surfaces-background-color);
  transition: border-color var(--transition-fast);
}
.field:focus-within { border-color: var(--semantics-links-color); }

.icon {
  position: absolute;
  left: var(--space-3);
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
  padding: var(--space-2) calc(var(--space-2) * 2 + 14px) var(--space-2) calc(var(--space-3) * 2 + 16px);
  border: 0;
  background: transparent;
  color: var(--semantics-content-color);
  font: inherit;
  font-size: var(--text-sm);
  outline: none;
}
.input::-webkit-search-cancel-button { display: none; }

.clear {
  position: absolute;
  right: var(--space-2);
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: 0;
  padding: var(--space-1);
  border-radius: var(--radius-sm);
  color: var(--semantics-content-secondary-color);
  cursor: pointer;
}
.clear:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
}
.clear:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}

@media (max-width: 700px) {
  .row { padding: var(--space-2) var(--space-3); }
}
</style>
