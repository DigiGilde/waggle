<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { forgottenEditsLabel, sendProblemsLabel, useSendProblems } from '../composables/useSendProblems';
import { pageOf } from '../lib/messageRoute';
import { outboxRoute } from '../lib/outboxRoute';

const route = useRoute();
const router = useRouter();
const { count, forgottenEdits } = useSendProblems();

/** The one of Uitgaande post that lists its rows on this page. */
const listed = computed(() => route.name === 'outbox-category' ? route.params.category : undefined);
const show = computed(() => count.value > 0 && listed.value !== 'mislukt');
const showForgotten = computed(() => forgottenEdits.value > 0 && listed.value !== 'wacht');
const buttonText = computed(() => pageOf(route) === 'outbox-category' ? 'Bekijk' : 'Bekijk in Uitgaande post');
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
        :text="buttonText"
        @click="router.push(outboxRoute('mislukt'))"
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
        :text="buttonText"
        @click="router.push(outboxRoute('wacht'))"
      />
    </nldd-banner>
  </nldd-container>
</template>
