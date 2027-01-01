<!-- "Alle servers" and one tab per linked server. State: useServerTabs. -->
<script setup lang="ts">
import type { useServerTabs } from '../composables/useServerTabs';

const props = defineProps<{
  tabs: ReturnType<typeof useServerTabs>['tabs']['value'];
  panelId: string;
  /** What a tab says, when that is more than the name of its server. */
  tabText?: (label: string, accountId: string | null) => string;
}>();

const emit = defineEmits<{ choose: [accountId: string | null] }>();

function onTabChange(event: Event): void {
  const item = (event as CustomEvent<{ item: HTMLElement }>).detail?.item;
  emit('choose', item?.dataset.accountId || null);
}
</script>

<template>
  <nldd-tab-bar
    accessible-label="Servers"
    @tab-change="onTabChange"
  >
    <nldd-tab-bar-item
      v-for="tab in tabs"
      :id="tab.domId"
      :key="tab.accountId ?? ''"
      :controls="panelId"
      :data-account-id="tab.accountId ?? ''"
      :text="props.tabText?.(tab.label, tab.accountId) ?? tab.label"
      :current="tab.current || undefined"
    />
  </nldd-tab-bar>
</template>
