<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { sendProblemsLabel, useSendProblems } from '../composables/useSendProblems';

const OUTBOX_PATH = '/uitgaande-post';

const route = useRoute();
const router = useRouter();
const { count } = useSendProblems();

// The outbox lists these rows itself, under Mislukt.
const show = computed(() => count.value > 0 && route.path !== OUTBOX_PATH);
</script>

<template>
  <div
    v-if="show"
    :class="['page-column', $style.wrap]"
  >
    <nldd-banner
      data-test="send-problems"
      variant="warning"
      size="sm"
      :text="`${sendProblemsLabel(count)}.`"
    >
      <nldd-button
        slot="actions"
        appearance="secondary"
        size="sm"
        text="Bekijk in Uitgaande post"
        @click="router.push(OUTBOX_PATH)"
      />
    </nldd-banner>
  </div>
</template>

<style module>
.wrap {
  padding-block: var(--primitives-space-16) var(--primitives-space-8);
}
</style>
