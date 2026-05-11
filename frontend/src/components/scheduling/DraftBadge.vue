<!--
  Small badge on a card row indicating "you have a draft / scheduled post on
  this card". Renders nothing if there's no signal to show.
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
  <span
    v-if="shouldRender"
    :class="$style.badge"
    :title="describe(hasDraft, scheduledCount)"
  >
    <nldd-icon v-if="scheduledCount > 0" name="calendar-event" class="icon-12" aria-hidden="true" />
    <nldd-icon v-else name="pencil-on-square" class="icon-12" aria-hidden="true" />
    <span v-if="scheduledCount > 0" :class="$style.count">{{ scheduledCount }}</span>
  </span>
</template>

<style module>
.badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 4px;
  border-radius: var(--radius-sm);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-secondary-color);
  font-size: var(--text-xs);
}

.count {
  font-weight: var(--font-weight-semibold);
  font-size: 0.85em;
}
</style>
