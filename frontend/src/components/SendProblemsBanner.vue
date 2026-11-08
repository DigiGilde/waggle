<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { forgottenEditsLabel, sendProblemsLabel, useSendProblems } from '../composables/useSendProblems';

const OUTBOX_PATH = '/uitgaande-post';

const route = useRoute();
const router = useRouter();
const { count, forgottenEdits } = useSendProblems();

// The outbox lists these rows itself, under Mislukt.
const show = computed(() => count.value > 0 && route.path !== OUTBOX_PATH);
const showForgotten = computed(() => forgottenEdits.value > 0 && route.path !== OUTBOX_PATH);
</script>

<template>
  <nldd-container
    v-if="show || showForgotten"
    class="page-column"
    gap="8"
    padding-top="16"
    padding-bottom="8"
  >
    <nldd-banner
      v-if="show"
      data-test="send-problems"
      variant="warning"
      size="sm"
      :text="`${sendProblemsLabel(count)}.`"
    >
      <nldd-button
        slot="actions"
        appearance="secondary"
        text="Bekijk in Uitgaande post"
        @click="router.push(OUTBOX_PATH)"
      />
    </nldd-banner>
    <nldd-banner
      v-if="showForgotten"
      data-test="forgotten-edits"
      variant="warning"
      size="sm"
      :text="`${forgottenEditsLabel(forgottenEdits)}. Sla de bewerking op of annuleer hem.`"
    >
      <nldd-button
        slot="actions"
        appearance="secondary"
        text="Bekijk in Uitgaande post"
        @click="router.push(OUTBOX_PATH)"
      />
    </nldd-banner>
  </nldd-container>
</template>
