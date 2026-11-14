<script setup lang="ts">
import { computed } from 'vue';

import { useMattermostAccounts } from '../../api/hooks';
import { useTriageRulesPerAccount } from '../../api/unread';
import type { AccountStatusResponse } from '../../types/api';
import HiddenChannelList from './HiddenChannelList.vue';

const { mattermostAccounts } = useMattermostAccounts();
const connected = computed(() =>
  mattermostAccounts.value.filter((a: AccountStatusResponse) => a.connected),
);
const rules = useTriageRulesPerAccount(
  () => connected.value.map((a) => a.id),
  'hidden',
);

/** A server whose list is still loading or failed keeps its place, so its
 *  state stays visible; one that hides nothing is left out. */
const shown = computed(() =>
  connected.value.filter((_, i) => {
    const r = rules.value[i];
    return !r || r.isPending || r.isError || (r.data?.items.length ?? 0) > 0;
  }),
);
</script>

<template>
  <div>
    <p :class="$style.text">
      Een verborgen kanaal staat niet op je Postvak en niet in Meelezen.
      Berichten waarin je bij naam wordt genoemd, zie je nog wel op je Postvak.
    </p>
    <p
      v-if="!connected.length"
      :class="$style.text"
    >
      Koppel eerst je Mattermost-account.
    </p>
    <nldd-inline-dialog
      v-else-if="!shown.length"
      icon="eye-slash"
      icon-color="secondary"
      text="Je hebt geen kanalen verborgen."
      supporting-text="Kies in het menu van een rij bij &quot;Berichten afleveren in&quot; voor &quot;Verborgen kanalen&quot;."
    />
    <template
      v-for="account in shown"
      :key="account.id"
    >
      <nldd-title
        v-if="connected.length > 1"
        size="display-6"
      >
        <h3>{{ account.label }}</h3>
      </nldd-title>
      <HiddenChannelList
        :account-id="account.id"
        :account-label="account.label"
      />
    </template>
  </div>
</template>

<style module>
.text {
  margin: 0;
}
</style>
