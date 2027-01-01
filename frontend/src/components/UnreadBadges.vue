<!-- How much is unread somewhere, with the mentions in it apart. -->
<script setup lang="ts">
defineProps<{
  unread: number;
  mentions: number;
  /** When the text beside it says the same. */
  decorative?: boolean;
}>();
</script>

<template>
  <nldd-badge
    v-if="mentions > 0"
    color="critical"
    icon="at"
    :number="mentions"
    :max="99"
    :accessible-label="mentions === 1 ? '1 vermelding' : `${mentions} vermeldingen`"
    :decorative="decorative || undefined"
  />
  <!-- Mattermost zeroes a muted channel's unread count but keeps its
       mentions, so an unconditional badge renders a bare "0". -->
  <nldd-badge
    v-if="unread > 0"
    color="neutral"
    :number="unread"
    :max="99"
    :accessible-label="`${unread} ongelezen`"
    :decorative="decorative || undefined"
  />
</template>
