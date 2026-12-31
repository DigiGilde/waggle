<!-- In a panel, to hide it. -->
<script setup lang="ts">
import { togglePanel } from '../../lib/togglePanel';
import { PANEL_NAME, type PanelId } from '../../stores/hiddenPanels';

defineProps<{ panel: PanelId }>();
</script>

<template>
  <nldd-icon-button
    :class="$style.button"
    appearance="neutral-transparent"
    icon="sidebar-left"
    :text="`${PANEL_NAME[panel]} verbergen`"
    :data-panel-button="panel"
    @click="togglePanel(panel, true)"
  />
</template>

<style module>
/* Its icon ends where the content below it does. */
.button {
  flex: none;
  margin-inline-end: calc(-1 * var(--primitives-space-12));
}
</style>
