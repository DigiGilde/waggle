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
const fieldRef = ref<HTMLElement | null>(null);

watch(
  overlay.openings,
  async (_count, before) => {
    // Back on a list that was narrowed down already, its message has focus.
    const isReturning = before === undefined && props.value;
    if (!overlay.isOpen.value || isReturning) return;
    await nextTick();
    fieldRef.value?.focus();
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
    :class="$style.row"
    role="search"
  >
    <nldd-container
      layout="row"
      vertical-alignment="center"
      gap="8"
      padding-block="8"
    >
      <nldd-search-field
        ref="fieldRef"
        :placeholder="placeholder"
        :value="value"
        :accessible-label="label"
        @input="onChange(($event as CustomEvent<{ value: string }>).detail.value)"
        @keydown="onKeyDown"
      />
      <!-- The field's own cross only clears it, and only shows with a term. -->
      <nldd-button
        appearance="neutral-transparent"
        text="Sluiten"
        accessible-label="Zoeken sluiten"
        @click="close"
      />
    </nldd-container>
  </div>
</template>

<style module>
.row {
  position: sticky;
  top: var(--context-inset-top, 0);
  z-index: 2;
  background: var(--semantics-surfaces-base-background-color);
}

/* A pane is padded by the height of its bar, and sticky counts from there. */
:global(nldd-shell[data-scroll='nested']) .row {
  top: 0;
}
</style>
