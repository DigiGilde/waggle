<!-- In the title bar of a page with a card list: opens the search row above that list. -->
<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from 'vue';

import { shortcutFor } from '../../lib/shortcuts';
import { isPhone } from '../../stores/menuPanel';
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
    v-if="isPhone"
    ref="button"
    appearance="neutral-transparent"
    icon="magnifier"
    text="Zoek in deze lijst"
    @click="overlay.open"
  />
  <nldd-tooltip
    v-else
    :shortcut="shortcutFor('search') || undefined"
  >
    <nldd-button
      ref="button"
      appearance="neutral-transparent"
      start-icon="magnifier"
      text="Zoek in deze lijst"
      :accessible-label="['Zoek in deze lijst', shortcutFor('search')].filter(Boolean).join(' ')"
      @click="overlay.open"
    />
  </nldd-tooltip>
</template>
