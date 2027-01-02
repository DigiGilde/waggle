<!--
  Above what stands beside hidden panels, to bring back the menu and the one
  right before it. That one leads back to the others. One without room comes
  over the page.
-->
<script setup lang="ts">
import { computed } from 'vue';

import { SIDE_PANEL_ICON } from '../../lib/cardIcons';
import { togglePanel } from '../../lib/togglePanel';
import { PANEL_NAME, panelIcon, type PanelId } from '../../stores/hiddenPanels';
import { openSheet } from '../../stores/panelSheet';

const props = defineProps<{
  panels: PanelId[];
  /** The ones that open over the page. */
  sheets?: PanelId[];
  /** In a panel it is a step back: the icon of a panel is there already, to hide it. */
  inPanel?: boolean;
  /** At the end of a bar the menu, which every page has, goes in the corner. */
  menuLast?: boolean;
}>();

const buttons = computed(() => {
  const ids = (Object.keys(PANEL_NAME) as PanelId[])
    .filter((id) => props.panels.includes(id) || props.sheets?.includes(id));
  const menu = ids.filter((id) => id === 'menu');
  const others = ids.filter((id) => id !== 'menu');
  return (props.menuLast ? [others, menu] : [menu, others]).filter((group) => group.length > 0).map((group) => {
    const id = group.at(-1)!;
    const isStepBack = props.inPanel && id !== 'menu';
    return {
      id,
      standsFor: group.join(' '),
      icon: isStepBack ? SIDE_PANEL_ICON.back : panelIcon(id),
      appearance: isStepBack ? 'accent-transparent' as const : 'neutral-transparent' as const,
    };
  });
});

function show(id: PanelId): void {
  if (props.sheets?.includes(id)) openSheet(id);
  else void togglePanel(id, false);
}
</script>

<template>
  <nldd-icon-button
    v-for="button in buttons"
    :key="button.id"
    :appearance="button.appearance"
    :icon="button.icon"
    :text="`${PANEL_NAME[button.id]} tonen`"
    :data-panel-button="button.standsFor"
    @click="show(button.id)"
  />
</template>
