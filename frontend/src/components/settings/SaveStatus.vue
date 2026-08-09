<!--
  What is happening to one setting, next to that setting. These panels save on
  change, so a status line at the foot of the card belongs to whichever field
  you last touched - which the reader cannot tell, and may not even see.

  Always mounted, even while empty: a live region has to be in the
  accessibility tree before its text arrives, or the announcement is missed.
-->
<script setup lang="ts">
defineProps<{
  /** The save is in flight and slow enough to be worth saying. */
  busy: boolean;
  /** Offline: the mutation is paused, so nothing is being saved at all. */
  paused: boolean;
}>();
</script>

<template>
  <div
    role="status"
    :class="$style.status"
  >
    <template v-if="paused">
      <span>Wachten op verbinding...</span>
    </template>
    <template v-else-if="busy">
      <!-- nldd-activity-indicator fills its parent, so it needs a box of its
           own: measured at 518x518 without one. timing="instant" because the
           delay is ours - the component's own 1000ms would stack on top. -->
      <nldd-activity-indicator
        timing="instant"
        :class="$style.spinner"
      />
      <span>Opslaan...</span>
    </template>
  </div>
</template>

<style module>
.status {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
}

/* No colour or size rule: this is a sentence the reader reads, so it takes the
   content tier, which is the default. It appears only when a save is slow or
   stuck, so it should not whisper. */
.status:empty {
  position: absolute;
}

.spinner {
  width: 20px;
  height: 20px;
  flex: none;
}
</style>
