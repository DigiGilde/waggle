<!--
  Empty state shown when the focus view has no cards (no Mattermost connection yet).
-->
<script setup lang="ts">
import { useRouter } from 'vue-router';

const router = useRouter();
</script>

<template>
  <div :class="$style.container">
    <div :class="$style.content">
      <nldd-title :size="4">
        <h2>Welkom bij Waggle</h2>
      </nldd-title>
      <p :class="$style.subtitle">
        Koppel Mattermost om je bewaarde berichten hier te verzamelen en verwerken.
      </p>
      <nldd-button
        variant="primary"
        text="Naar instellingen"
        @click="router.push('/instellingen')"
      />
    </div>
  </div>
</template>

<style module>
.container {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: var(--primitives-space-64) var(--primitives-space-16) var(--primitives-space-32);
}

.content {
  max-width: 480px;
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
  align-items: center;
}

.subtitle {
  color: var(--semantics-content-color);
}
</style>
