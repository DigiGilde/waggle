<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';

const route = useRoute();

// Read optional OIDC error params from the URL (e.g. appended by backend
// after a failed Keycloak callback).
const errorCode = computed(() => route.query.error as string | undefined);
const errorDescription = computed(() => route.query.error_description as string | undefined);
const errorMessage = computed(() => {
  if (!errorCode.value) return null;
  return errorDescription.value || errorCode.value;
});

const startLogin = () => {
  window.location.href = '/api/auth/login';
};
</script>

<template>
  <div :class="$style.container">
    <div :class="$style.card">
      <h1 :class="$style.title" aria-label="Waggle">
        <span :class="$style.logo" aria-hidden="true">W</span>
        <span :class="$style.wordmark" aria-hidden="true">aggle</span>
      </h1>
      <p :class="$style.subtitle">Persoonlijk command-centrum voor Mattermost</p>

      <!-- Always-in-DOM alert region. role=alert + aria-live=polite must be
           present at hydration so screen readers register the live region
           up front; the error itself toggles via v-if inside the wrapper.
           WCAG 2.1 4.1.3. -->
      <div role="alert" aria-live="polite" :class="$style.alertRegion">
        <div v-if="errorMessage" :class="$style.error">
          <nldd-icon name="exclamation-triangle" size="md" aria-hidden="true" />
          <span>{{ errorMessage }}</span>
        </div>
      </div>

      <nldd-button
        variant="primary"
        full-width="true"
        text="Inloggen"
        @click="startLogin"
      ></nldd-button>
    </div>
  </div>
</template>

<style module>
.container {
  min-height: 100vh;
  min-height: 100svh;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 12vh var(--space-4) var(--space-4);
  background: var(--semantics-surfaces-background-color);
}

.card {
  width: 100%;
  max-width: 440px;
  padding: var(--space-8);
  background: var(--semantics-surfaces-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-md);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  text-align: center;
}

.title {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  margin: 0;
  color: var(--semantics-content-color);
}

.logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  background: var(--semantics-links-color);
  color: var(--color-primary-fg);
  border-radius: var(--radius-md);
  font-size: var(--text-xl);
  font-weight: var(--font-weight-bold);
}

.wordmark {
  font-size: var(--text-2xl);
  font-weight: var(--font-weight-bold);
  letter-spacing: -0.01em;
}

.subtitle {
  color: var(--semantics-content-color);
  margin-top: calc(var(--space-2) * -1);
  margin-bottom: 0;
}

/* Empty alert region drops out of the flex flow so it doesn't add a gap
 * above the inloggen-button when there is no error to show. */
.alertRegion:empty { display: none; }

.error {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  background: var(--color-danger-bg);
  color: var(--semantics-content-error-color);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  text-align: left;
}
</style>
