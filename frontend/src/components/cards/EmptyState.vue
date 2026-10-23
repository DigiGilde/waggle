<!--
  Empty state for a page that has nothing to show without a Mattermost
  connection: the Postvak (which is also "/"), Meelezen and Nog te doen.
-->
<script setup lang="ts">
import { useRouter } from 'vue-router';

const router = useRouter();
</script>

<template>
  <div :class="$style.container">
    <nldd-inline-dialog
      :class="$style.dialog"
      size="lg"
      :heading-level="2"
      text="Welkom bij Waggle"
      supporting-text="Koppel Mattermost om je berichten hier te verzamelen en verwerken."
    >
      <nldd-button
        slot="actions"
        :class="$style.action"
        appearance="primary"
        text="Naar instellingen"
        @click="router.push('/instellingen')"
      />
    </nldd-inline-dialog>
  </div>
</template>

<style module>
.container {
  display: flex;
  justify-content: center;
  padding: var(--primitives-space-64) var(--primitives-space-16) var(--primitives-space-32);
}

.action {
  /* nldd-inline-dialog wraps its actions slot in a vertical nldd-button-group,
   * where a block-level button fills the width. The group exposes no attribute
   * for a content-sized button, so size the host itself. */
  width: fit-content;
  align-self: center;
}

.dialog {
  /* nldd-inline-dialog already caps its body at var(--primitives-area-480);
   * widen that instead of adding a second, narrower limit on top of it. */
  --primitives-area-480: var(--primitives-area-640);
}
</style>
