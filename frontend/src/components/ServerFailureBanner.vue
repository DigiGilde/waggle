<!--
  Servers that did not answer on a page that lists them all. Every one: the
  reason and another try. Some: which ones, since the rest is still there.
  Nothing when all of them answered.
-->
<script setup lang="ts">
import { computed } from 'vue';

import type { PerAccountState } from '../api/perAccount';
import { failureText } from '../lib/mattermostFailure';

const props = defineProps<{
  state: Pick<PerAccountState, 'isAllFailed' | 'accountErrors' | 'refetch'>;
  /** What is missing, as the start of a sentence. */
  what: string;
  /** Whether the page shows nothing of the servers that did answer. */
  othersHidden?: boolean;
}>();

const reason = computed(() =>
  failureText(
    props.state.accountErrors.map((e) => e.error),
    props.what,
  ),
);

const partial = computed(() => {
  const servers = props.state.accountErrors.map((e) => e.label).join(', ');
  const others = props.othersHidden ? '' : ' De andere account(s) worden wel getoond.';
  return `Kon geen verbinding maken met ${servers}.${others}`;
});
</script>

<template>
  <nldd-banner
    v-if="state.isAllFailed"
    variant="critical"
    :text="reason"
  >
    <nldd-button
      slot="actions"
      appearance="secondary"
      text="Opnieuw proberen"
      @click="state.refetch"
    />
  </nldd-banner>
  <nldd-banner
    v-else-if="state.accountErrors.length > 0"
    variant="warning"
    size="sm"
    :text="partial"
  />
</template>
