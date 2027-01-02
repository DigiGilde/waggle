<!-- In a panel, to hide it. -->
<script setup lang="ts">
import { togglePanel } from '../../lib/togglePanel';
import { PANEL_NAME, panelIcon, type PanelId } from '../../stores/hiddenPanels';

defineProps<{ panel: PanelId }>();
</script>

<template>
  <nldd-icon-button
    appearance="neutral-transparent"
    :icon="panelIcon(panel)"
    :text="`${PANEL_NAME[panel]} verbergen`"
    :data-panel-button="panel"
    @click="togglePanel(panel, true)"
  />
</template>
