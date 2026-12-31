<!-- In the title bar of a page with a card list: opens the search row above that list. -->
<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from 'vue';

import { shortcutFor } from '../../lib/shortcuts';
import { useSearchOverlay } from '../../stores/searchOverlay';

const overlay = useSearchOverlay();
const button = useTemplateRef<HTMLElement>('button');

// The row goes with the focus in it.
watch(overlay.isOpen, async (open) => {
  if (open) return;
  await nextTick();
  if (document.activeElement === document.body) button.value?.focus();
});
</script>

<template>
  <nldd-icon-button
    ref="button"
    appearance="neutral-transparent"
    icon="magnifier"
    text="Zoeken"
    :shortcut="shortcutFor('search') || undefined"
    @click="overlay.open"
  />
</template>
