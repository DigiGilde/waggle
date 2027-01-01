<!-- The categories of a page with cards, each with how many it holds. -->
<script setup lang="ts">
import { useRouter, type RouteLocationRaw } from 'vue-router';

import { isPlainClick } from '../../lib/plainClick';
import type { PanelId } from '../../stores/hiddenPanels';
import SidePanel from '../panels/SidePanel.vue';

export interface CategoryRow {
  key: string;
  text: string;
  icon: string;
  count?: number;
  to: RouteLocationRaw;
  current: boolean;
}

defineProps<{
  rows: CategoryRow[];
  place: 'primary-sidebar' | 'sheet';
  /** See SidePanel. */
  parent?: { text: string };
  hiddenPanels: PanelId[];
}>();
const emit = defineEmits<{
  back: [];
  /** Just before it goes there. */
  pick: [];
}>();

const router = useRouter();

function onClick(e: MouseEvent, row: CategoryRow): void {
  if (!isPlainClick(e)) return;
  e.preventDefault();
  emit('pick');
  // Going to where the reader is would take that page to its top.
  if (!row.current) void router.push(row.to);
}
</script>

<template>
  <SidePanel
    panel="categories"
    title="Categorieën"
    :place="place"
    :is-page="false"
    :is-opened="false"
    :can-hide="place !== 'sheet'"
    :parent="parent"
    :hidden-panels="hiddenPanels"
    @back="emit('back')"
  >
    <nldd-list
      type="navigation"
      accessible-label="Categorieën"
      dividers="on-touch"
    >
      <nldd-list-item
        v-for="row in rows"
        :key="row.key"
        :href="router.resolve(row.to).href"
        :current="row.current || undefined"
        @click="onClick($event, row)"
      >
        <nldd-icon-cell
          size="20"
          :icon="row.icon"
        />
        <nldd-spacer-cell size="12" />
        <nldd-text-cell :text="row.text" />
        <nldd-text-cell
          v-if="row.count !== undefined"
          width="fit-content"
          color="secondary"
          :text="String(row.count)"
        />
      </nldd-list-item>
    </nldd-list>
  </SidePanel>
</template>
