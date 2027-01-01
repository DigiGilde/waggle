<!--
  The menu, with a page beside it in the default slot: an nldd-page with
  slot="main". Without room for both the menu comes over the page.
-->
<script setup lang="ts">
import { onScopeDispose, useTemplateRef, watch } from 'vue';

import { useSideBySide } from '../../composables/useSideBySide';
import { focusTitle, PAGE_TITLE_ID } from '../../lib/pageFocus';
import { PANEL_NAME } from '../../stores/hiddenPanels';
import { menuHidden, setSideBySide } from '../../stores/menuPanel';
import { isSheetOpen, onSheetClosed, sheetPanel } from '../../stores/panelSheet';
import ChannelPanels from '../channel/ChannelPanels.vue';
import PanelSheet from '../panels/PanelSheet.vue';
import DevUserSwitcher from './DevUserSwitcher.vue';
import MenuPanel from './MenuPanel.vue';

/** The two minimum widths in .panes. */
const SIDE_BY_SIDE_PX = 248 + 721;

const splitView = useTemplateRef<HTMLElement>('splitView');
const sideBySide = useSideBySide(splitView, SIDE_BY_SIDE_PX);
watch(sideBySide, setSideBySide, { immediate: true, flush: 'sync' });
onScopeDispose(() => setSideBySide(false));

// Without room the menu goes, and so would the focus in it.
watch(sideBySide, (fits) => {
  const active = document.activeElement;
  if (!fits && splitView.value?.firstElementChild?.contains(active)) focusTitle();
});

// The skip link itself goes to the split view, where the menu comes first.
function focusContent(): void {
  const page = document.getElementById(PAGE_TITLE_ID)?.closest('nldd-page');
  const first = page?.querySelector<HTMLElement>(':scope > :not([slot])');
  first?.setAttribute('tabindex', '-1');
  first?.focus();
}
</script>

<template>
  <div :class="$style.layout">
    <nldd-skip-link
      text="Direct naar de inhoud"
      @click="focusContent"
    />
    <!-- As a sheet, never opened, the hidden menu is out of view and out of the tab order. -->
    <nldd-navigation-split-view
      ref="splitView"
      :class="$style.panes"
      :primary-sidebar-as-sheet="menuHidden || undefined"
    >
      <MenuPanel v-if="sideBySide" />
      <slot />
    </nldd-navigation-split-view>
    <!-- Keyed: what was over the page may now have room beside it. -->
    <PanelSheet
      :key="String(sideBySide)"
      v-model:open="isSheetOpen"
      :label="PANEL_NAME[sheetPanel]"
      @closed="onSheetClosed"
    >
      <MenuPanel
        v-if="sheetPanel === 'menu'"
        in-sheet
      />
      <ChannelPanels v-else-if="sheetPanel !== 'categories'" />
    </PanelSheet>
    <DevUserSwitcher />
  </div>
</template>

<style module>
.layout {
  display: flex;
  flex-direction: column;
}

.panes {
  /* Wide enough for the page that its layout for narrow screens (max-width
     700px and less) only ever goes with the menu out of the way. */
  --_navigation-split-view-primary-sidebar-min-width: 248px;
  --_navigation-split-view-main-min-width: 721px;

  flex: 1;
  min-height: 0;
}
</style>
