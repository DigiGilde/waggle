<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';

import { useAcceptTerms, useMe } from '../api/hooks';
import AccountPanel from '../components/settings/AccountPanel.vue';
import TopNav from '../components/topnav/TopNav.vue';

const router = useRouter();
const me = useMe();
const acceptTerms = useAcceptTerms();

// Mutually exclusive: accepting swaps the disclaimer out for the connect step.
const alreadyAccepted = computed(() => me.data.value?.terms_accepted === true);
const showConnectStep = computed(() => alreadyAccepted.value);

// Checkbox state for the disclaimer confirmation.
const understood = ref(false);

async function handleAccept() {
  if (!understood.value || alreadyAccepted.value) return;
  await acceptTerms.mutateAsync({ version: 1 });
  // Stay on /welkom; the me query refetch flips us to the connect step.
}

function onConnected() {
  router.replace('/');
}
</script>

<template>
  <nldd-page :class="[$style.page, 'full-vh']">
    <TopNav slot="header" :show-search="false" />
    <div :class="$style.body">
      <nldd-title :size="3" :class="$style.welkomTitle">
        <h1>Welkom bij Waggle</h1>
      </nldd-title>
      <nldd-spacer size="32" direction="vertical" />

      <nldd-card v-if="!alreadyAccepted">
        <div :class="$style.panel">
          <nldd-title :size="4">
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
              :checked="understood"
              :disabled="acceptTerms.isPending.value"
              @change="(e: Event) => understood = (e as CustomEvent<{ checked: boolean }>).detail?.checked ?? (e.target as HTMLInputElement).checked"
            />

            <nldd-button
              variant="primary"
              :text="acceptTerms.isPending.value ? 'Accepteren...' : 'Accepteren'"
              :disabled="!understood || acceptTerms.isPending.value"
              @click="handleAccept"
            ></nldd-button>

            <div v-if="acceptTerms.isError.value" :class="$style.error" role="alert">
              Er is iets misgegaan. Probeer het opnieuw.
            </div>
          </div>
        </div>
      </nldd-card>

      <template v-if="showConnectStep">

        <nldd-card>
          <div :class="$style.panel">
            <nldd-title :size="4">
              <h2>Mattermost koppelen</h2>
            </nldd-title>
            <p :class="$style.disclaimer">
              Koppel je Mattermost-account om aan de slag te gaan. Je kunt dit ook
              later doen via Instellingen.
            </p>

            <AccountPanel
              provider="mattermost"
              @connected="onConnected"
            >
              <template #secondary-action>
                <nldd-button
                  variant="neutral-tinted"
                  text="Sla over voor nu"
                  @click="router.replace('/')"
                />
              </template>
            </AccountPanel>
          </div>
        </nldd-card>
      </template>
    </div>
  </nldd-page>
</template>

<style module>
.page {
  background: var(--semantics-surfaces-base-background-color);
}

.body {
  width: 100%;
  max-width: 820px;
  margin: 0 auto;
  padding: var(--primitives-space-32) var(--primitives-space-16);
}

.panel {
  padding: var(--primitives-space-24);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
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
  gap: var(--primitives-space-12);
}

.error {
  background: var(--color-danger-bg);
  color: var(--semantics-content-critical-color);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  border-radius: var(--primitives-corner-radius-sm);
}
</style>
