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
    <div :class="$style.body">
      <nldd-title :size="4">
        <h1>Voorwaarden</h1>
      </nldd-title>
      <p :class="$style.intro">
        <template v-if="acceptedOn">
          Deze voorwaarden heb je bij je eerste aanmelding op {{ acceptedOn }} geaccepteerd.
        </template>
        <template v-else>
          Deze voorwaarden heb je bij je eerste aanmelding geaccepteerd.
        </template>
      </p>
      <nldd-card>
        <div :class="$style.panel">
          <TermsText />
        </div>
      </nldd-card>
    </div>
  </PageShell>
</template>

<style module>
.body {
  width: 100%;
  max-width: var(--content-max-width);
  margin: 0 auto;
  padding: var(--primitives-space-24) var(--primitives-space-16);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
}

.intro {
  color: var(--semantics-content-color);
  margin: 0;
}

.panel {
  padding: var(--primitives-space-24);
}
</style>
