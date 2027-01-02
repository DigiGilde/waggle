<!--
  Panels over the page, where there is no room for them beside it. The page
  stays as it is behind them. Each panel in the default slot is an nldd-page, of
  which one shows (stores/panelSheet.ts). A page adds its own through `sheetHost`.
-->
<script setup lang="ts">
import { nextTick, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { useScrollLock } from '../../composables/useScrollLock';
import { focusTitle } from '../../lib/pageFocus';
import { sheetHost } from '../../stores/panelSheet';

const isOpen = defineModel<boolean>('open', { required: true });
defineProps<{ label: string }>();
/** It has slid away. */
const emit = defineEmits<{ closed: [] }>();

const route = useRoute();
const sheet = useTemplateRef<HTMLElement>('sheet');
// The panels are there from just before it slides in until it has slid away.
const isDrawn = ref(false);
const isShown = ref(false);
useScrollLock(isDrawn);
let openedOn = '';

watch(isOpen, async (open) => {
  if (!open) {
    isShown.value = false;
    return;
  }
  openedOn = route.path;
  isDrawn.value = true;
  sheetHost.value = sheet.value;
  await nextTick();
  isShown.value = isOpen.value;
});

function leave(): void {
  isOpen.value = false;
  isDrawn.value = false;
  sheetHost.value = null;
}
/** NLDD has put focus back on the button by now, unless that is gone. */
function settle(): void {
  const active = document.activeElement;
  // A dialog that closed keeps focus until the browser draws again.
  const isLost = active === document.body || sheet.value?.contains(active);
  if (isLost || route.path !== openedOn) focusTitle();
  emit('closed');
}
async function onClosed(): Promise<void> {
  leave();
  await nextTick();
  settle();
}

// The back button of the browser closes it, and the page stays. It closes right
// away: the guard comes after the one that asks the server who this is.
const router = useRouter();
let refused: string | undefined;
const stops = [
  router.options.history.listen((to) => {
    if (!isOpen.value) return;
    isOpen.value = false;
    refused = router.resolve(to).fullPath;
  }),
  router.beforeEach((to) => {
    isOpen.value = false;
    return to.fullPath !== refused;
  }),
  // Its button still works while a page is loading. What it opened goes with that page.
  router.afterEach((_to, _from, failure) => {
    refused = undefined;
    if (!failure) isOpen.value = false;
  }),
];
onUnmounted(() => {
  for (const stop of stops) stop();
  if (!isDrawn.value) return;
  leave();
  settle();
});
</script>

<template>
  <Teleport to="body">
    <nldd-sheet
      ref="sheet"
      placement="left"
      :accessible-label="label"
      :open="isShown || undefined"
      :data-overlay="isDrawn || undefined"
      @close="onClosed"
    >
      <slot v-if="isDrawn" />
    </nldd-sheet>
  </Teleport>
</template>
