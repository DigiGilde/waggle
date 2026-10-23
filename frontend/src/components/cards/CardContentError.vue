<!--
  Shown on a list whose card content did not come back from Mattermost. The
  cards themselves are local and keep working (status, planning, notes); only
  their message bodies are missing, so this sits above the list rather than
  replacing it.
-->
<script setup lang="ts">
import type { CardContentLookup } from '../../api/cardContent';

defineProps<{ content: CardContentLookup }>();
</script>

<template>
  <!-- The banner derives role="alert" from its variant; setting one here
       would override it. -->
  <nldd-banner
    v-if="content.isError"
    :class="$style.banner"
    variant="critical"
    text="Inhoud kon niet uit Mattermost geladen worden"
  >
    <nldd-button
      slot="actions"
      appearance="secondary"
      text="Opnieuw proberen"
      @click="content.refetch()"
    />
  </nldd-banner>
</template>

<style module>
.banner {
  margin-bottom: var(--primitives-space-8);
}
</style>
