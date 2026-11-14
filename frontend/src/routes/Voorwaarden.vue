<script setup lang="ts">
import { computed } from 'vue';

import { useMe } from '../api/hooks';
import PageShell from '../components/PageShell.vue';
import TermsText from '../components/TermsText.vue';
import TopNav from '../components/topnav/TopNav.vue';
import { formatDateLong } from '../lib/timeFormat';

const me = useMe();

// Empty when the timestamp is absent or unparseable (synthetic dev user,
// accounts from before the column) - the sentence then omits the date.
const acceptedOn = computed(() => formatDateLong(me.data.value?.terms_accepted_at));
</script>

<template>
  <PageShell>
    <template #nav>
      <TopNav :show-search="false" />
    </template>
    <div class="page-column">
      <nldd-container
        layout="stack"
        gap="16"
        padding-top="8"
        padding-bottom="24"
      >
        <nldd-title size="display-3">
          <h1>Voorwaarden</h1>
        </nldd-title>
        <p>
          <template v-if="acceptedOn">
            Deze voorwaarden heb je bij je eerste aanmelding op {{ acceptedOn }} geaccepteerd.
          </template>
          <template v-else>
            Deze voorwaarden heb je bij je eerste aanmelding geaccepteerd.
          </template>
        </p>
        <nldd-card>
          <nldd-container padding="24">
            <TermsText />
          </nldd-container>
        </nldd-card>
      </nldd-container>
    </div>
  </PageShell>
</template>
