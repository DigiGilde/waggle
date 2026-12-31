<!--
  Above what stands beside a hidden panel, to bring it back. With more than one
  the button opens a menu.
-->
<script setup lang="ts">
import { computed } from 'vue';

import { togglePanel } from '../../lib/togglePanel';
import { PANEL_NAME, type PanelId } from '../../stores/hiddenPanels';

const props = defineProps<{ panels: PanelId[] }>();

const shown = computed(() => (Object.keys(PANEL_NAME) as PanelId[]).filter((id) => props.panels.includes(id)));

async function onSelect(e: Event): Promise<void> {
  const value = (e.target as HTMLElement).getAttribute('value');
  if (value === 'all') for (const id of [...props.panels]) await togglePanel(id, false);
  else if (value) await togglePanel(value as PanelId, false);
}
</script>

<template>
  <div
    v-if="shown.length > 0"
    :class="$style.buttons"
  >
    <nldd-icon-button
      v-if="shown.length === 1"
      appearance="neutral-transparent"
      icon="sidebar-left"
      :text="`${PANEL_NAME[shown[0]]} tonen`"
      :data-panel-button="shown[0]"
      @click="togglePanel(shown[0], false)"
    />
    <nldd-icon-button
      v-else
      appearance="neutral-transparent"
      icon="sidebar-left"
      text="Panelen tonen"
      expandable
      :data-panel-button="shown.join(' ')"
    >
      <nldd-menu
        slot="popup"
        placement="bottom-start"
        @select="onSelect"
      >
        <nldd-menu-item
          v-for="id in shown"
          :key="id"
          :text="PANEL_NAME[id]"
          :value="id"
        />
        <nldd-menu-divider />
        <nldd-menu-item
          text="Alles tonen"
          value="all"
        />
      </nldd-menu>
    </nldd-icon-button>
  </div>
</template>

<style module>
.buttons {
  display: flex;
}
</style>
