<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';

import { useAcceptTerms, useAccounts, useMe } from '../api/hooks';
import AccountPanel from '../components/settings/AccountPanel.vue';
import TopNav from '../components/topnav/TopNav.vue';

const router = useRouter();
const me = useMe();
const acceptTerms = useAcceptTerms();
const accounts = useAccounts();

// True once the user already accepted the terms (e.g. when they re-visit
// /welkom directly after acceptance). The form is then read-only.
const alreadyAccepted = computed(() => me.data.value?.terms_accepted === true);

// Show the Mattermost connection step once terms are accepted.
const showConnectStep = computed(() => alreadyAccepted.value);

const mattermost = computed(
  () => accounts.data.value?.accounts.find((a) => a.provider === 'mattermost'),
);

// Checkbox state for the disclaimer confirmation.
const understood = ref(false);
const checkboxChecked = computed(() => alreadyAccepted.value || understood.value);

async function handleAccept() {
  if (!understood.value || alreadyAccepted.value) return;
  await acceptTerms.mutateAsync({ version: 1 });
  // Stay on /welkom to show the Mattermost connect step. showConnectStep
  // will become true as soon as the me query refetches (invalidated by
  // useAcceptTerms onSuccess hook).
}

function onConnected() {
  router.replace('/');
}
</script>

<template>
  <nldd-page :class="$style.page">
    <TopNav slot="header" :show-search="false" />
    <div :class="$style.body">
      <nldd-title size="3" :class="$style.welkomTitle">
        <h1>Welkom bij Waggle</h1>
      </nldd-title>
      <nldd-spacer size="32" direction="vertical" />

      <nldd-card>
        <div :class="$style.panel">
          <nldd-title size="4">
            <h2>Eerst even aandacht voor de risico's</h2>
          </nldd-title>
          <p :class="$style.disclaimer">
            Waggle is een project ontwikkeld voor eigen gebruik. We doen ons best om het
            werkend en veilig te houden, maar er is geen formele support. Als er iets stuk
            gaat, kan het even duren voordat we 't oplossen.
          </p>
          <p :class="$style.disclaimer">
            Het doel is dat je alleen toegang hebt tot je eigen gegevens en berichten. In
            Waggle krijg je een eigen werkruimte waarin je aan de slag kan. Dit wordt niet
            gedeeld met andere gebruikers, tenzij we per abuis een fout maken. Omdat dit
            een hobby-project is, moet je je bewust zijn van dit risico.
          </p>
          <p :class="$style.disclaimer">
            Je kunt op elk moment stoppen en je account weggooien. Mocht je data willen
            bewaren, dan kun je deze exporteren. Indien gewenst kun je deze export
            versleutelen.
          </p>

          <div :class="$style.acceptRow">
            <nldd-checkbox-field
              label="Ik begrijp deze risico's"
              :checked="checkboxChecked"
              :disabled="alreadyAccepted || acceptTerms.isPending.value"
              @change="(e: Event) => understood = (e as CustomEvent<{ checked: boolean }>).detail?.checked ?? (e.target as HTMLInputElement).checked"
            />

            <nldd-button
              variant="primary"
              :text="alreadyAccepted ? 'Geaccepteerd' : (acceptTerms.isPending.value ? 'Accepteren...' : 'Accepteren')"
              :disabled="alreadyAccepted || !understood || acceptTerms.isPending.value"
              @click="handleAccept"
            ></nldd-button>

            <div v-if="acceptTerms.isError.value" :class="$style.error" role="alert">
              Er is iets misgegaan. Probeer het opnieuw.
            </div>
          </div>
        </div>
      </nldd-card>

      <template v-if="showConnectStep">
        <nldd-spacer size="32" direction="vertical" />

        <nldd-card>
          <div :class="$style.panel">
            <nldd-title size="4">
              <h2>Mattermost koppelen</h2>
            </nldd-title>
            <p :class="$style.disclaimer">
              Koppel je Mattermost-account om aan de slag te gaan. Je kunt dit ook
              later doen via Instellingen.
            </p>

            <AccountPanel
              provider="mattermost"
              :account="mattermost"
              @connected="onConnected"
            />

            <nldd-button
              variant="neutral-transparent"
              text="Sla over voor nu"
              @click="router.replace('/')"
            />
          </div>
        </nldd-card>
      </template>
    </div>
  </nldd-page>
</template>

<style module>
.page {
  min-height: 100vh;
  min-height: 100svh;
  background: var(--semantics-surfaces-background-color);
}

.body {
  width: 100%;
  max-width: 820px;
  margin: 0 auto;
  padding: var(--space-8) var(--space-4);
}

.panel {
  padding: var(--space-6);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.welkomTitle {
  display: block;
  text-align: center;
}

.disclaimer {
  color: var(--semantics-content-color);
  line-height: 1.6;
  margin: 0;
}

.acceptRow {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.error {
  background: var(--color-danger-bg);
  color: var(--semantics-content-error-color);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
}
</style>
