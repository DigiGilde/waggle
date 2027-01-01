<!--
  The menu, with a page beside it in the default slot: an nldd-page with
  slot="main". Without room for both the menu comes over the page.
-->
<script setup lang="ts">
import { onScopeDispose, useTemplateRef, watch } from 'vue';

import { useSideBySide } from '../../composables/useSideBySide';
import { focusTitle, PAGE_TITLE_ID } from '../../lib/pageFocus';
import { hasBottomBar, isMenuSheetOpen, menuHidden, setSideBySide } from '../../stores/menuPanel';
import PanelSheet from '../panels/PanelSheet.vue';
import BottomBar from './BottomBar.vue';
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

// A window gives focus back to what had it before, which has to be on the page
// by then and not in the sheet.
let afterClose: (() => void) | undefined;
function closeThen(action: () => void): void {
  afterClose = action;
  isMenuSheetOpen.value = false;
}
function onClosed(): void {
  afterClose?.();
  afterClose = undefined;
}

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
    <nldd-bar-split-view :class="$style.bars">
      <!-- As a sheet, never opened, the hidden menu is out of view and out of the tab order. -->
      <nldd-navigation-split-view
        ref="splitView"
        slot="main"
        :class="$style.panes"
        :primary-sidebar-as-sheet="menuHidden || undefined"
      >
        <MenuPanel v-if="sideBySide" />
        <slot />
      </nldd-navigation-split-view>
      <BottomBar
        v-if="hasBottomBar"
        slot="toolbar-sm"
      />
    </nldd-bar-split-view>
    <PanelSheet
      v-if="!sideBySide"
      v-model:open="isMenuSheetOpen"
      label="Menu"
      @closed="onClosed"
    >
      <MenuPanel
        in-sheet
        @act="closeThen"
      />
    </PanelSheet>
    <DevUserSwitcher />
  </div>
</template>

<style module>
.layout {
  display: flex;
  flex-direction: column;
}

.bars {
  flex: 1;
  min-height: 0;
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
