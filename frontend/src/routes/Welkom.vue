<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';

import { useAcceptTerms } from '../api/hooks';
import TermsText from '../components/TermsText.vue';
import TopNav from '../components/topnav/TopNav.vue';

const router = useRouter();
const acceptTerms = useAcceptTerms();

// Checkbox state for the disclaimer confirmation.
const understood = ref(false);

async function handleAccept() {
  if (!understood.value || acceptTerms.isPending.value) return;
  try {
    await acceptTerms.mutateAsync({ version: 1 });
  } catch {
    // The isError alert below asks the user to retry.
    return;
  }
  router.replace('/');
}
</script>

<template>
  <nldd-page :class="[$style.page, 'full-vh']">
    <nldd-skip-link
      slot="header"
      text="Direct naar de inhoud"
    >
      <TopNav :show-search="false" />
    </nldd-skip-link>
    <div :class="$style.body">
      <nldd-title
        :size="3"
        :class="$style.welkomTitle"
      >
        <h1>Welkom bij Waggle</h1>
      </nldd-title>
      <nldd-spacer
        size="32"
        direction="vertical"
      />

      <nldd-card>
        <nldd-container
          layout="stack"
          gap="16"
          padding="24"
        >
          <nldd-title :size="4">
            <h2>Eerst even aandacht voor de risico's</h2>
          </nldd-title>
          <TermsText />

          <nldd-container
            layout="stack"
            gap="12"
          >
            <nldd-checkbox-field
              label="Ik begrijp deze risico's"
              :checked="understood"
              :disabled="acceptTerms.isPending.value"
              @change="(e: Event) => understood = (e as CustomEvent<{ checked: boolean }>).detail?.checked ?? (e.target as HTMLInputElement).checked"
            />

            <nldd-button
              appearance="primary"
              :text="acceptTerms.isPending.value ? 'Accepteren...' : 'Accepteren'"
              :disabled="!understood || acceptTerms.isPending.value"
              @click="handleAccept"
            />

            <div
              v-if="acceptTerms.isError.value"
              :class="$style.error"
              role="alert"
            >
              Er is iets misgegaan. Probeer het opnieuw.
            </div>
          </nldd-container>
        </nldd-container>
      </nldd-card>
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

.welkomTitle {
  /* nldd-title resets slotted children with `text-align: start !important`, so
     text-align never reaches the h1. Shrink the host to its content and centre
     that instead. The parent is a plain block, so align-self would do nothing. */
  display: block;
  width: fit-content;
  margin-inline: auto;
}

.error {
  background: var(--color-danger-bg);
  color: var(--semantics-content-critical-color);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  border-radius: var(--primitives-corner-radius-sm);
}
</style>
