<!--
  Empty state shown when the focus view has no cards (no Mattermost connection yet).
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
      supporting-text="Koppel Mattermost om je bewaarde berichten hier te verzamelen en verwerken."
    >
      <nldd-button
        slot="actions"
        variant="primary"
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

.dialog {
  max-width: 480px;
}
</style>
