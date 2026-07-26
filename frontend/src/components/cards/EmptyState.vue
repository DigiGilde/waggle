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
      <h2 :class="$style.title">Welkom bij Waggle</h2>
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
  padding: var(--space-16) var(--space-4) var(--space-8);
}

.content {
  max-width: 480px;
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  align-items: center;
}

.title {
  font-size: var(--primitives-font-size-300);
  font-weight: var(--font-weight-bold);
}

.subtitle {
  color: var(--semantics-content-color);
  font-size: var(--primitives-font-size-90);
  line-height: var(--primitives-line-height-snug);
}
</style>
