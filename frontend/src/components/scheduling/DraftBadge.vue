<!--
  Small badge on a card row indicating "you have a draft / scheduled post on
  this card". Renders nothing if there's no signal to show. The accessible-label
  carries the meaning since the nldd-tag is icon-only / icon+count.
-->
<script setup lang="ts">
import { computed } from 'vue';

export interface DraftBadgeProps {
  hasDraft?: boolean;
  scheduledCount?: number;
}

const props = withDefaults(defineProps<DraftBadgeProps>(), {
  scheduledCount: 0,
});

const shouldRender = computed(() => props.hasDraft || props.scheduledCount > 0);

function describe(hasDraft: boolean | undefined, scheduledCount: number): string {
  if (scheduledCount > 0 && hasDraft) {
    return `${scheduledCount} ingepland · concept open`;
  }
  if (scheduledCount > 0) {
    return scheduledCount === 1
      ? '1 bericht ingepland'
      : `${scheduledCount} berichten ingepland`;
  }
  return 'Concept open';
}
</script>

<template>
  <nldd-tag
    v-if="shouldRender && scheduledCount > 0"
    color="neutral"
    size="sm"
    variant="icon-and-text"
    icon="calendar-event"
    :text="String(scheduledCount)"
    :accessible-label="describe(hasDraft, scheduledCount)"
    :title="describe(hasDraft, scheduledCount)"
  />
  <nldd-tag
    v-else-if="shouldRender"
    color="neutral"
    size="sm"
    variant="icon"
    icon="pencil-on-square"
    :accessible-label="describe(hasDraft, scheduledCount)"
    :title="describe(hasDraft, scheduledCount)"
  />
</template>
