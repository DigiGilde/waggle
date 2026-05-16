<script setup lang="ts">
import { onMounted } from 'vue';

// Landing page after a successful self-service account deletion.
// Backend redirects here via the Keycloak end-session post_logout_redirect_uri.
// No auth-guard - the user has no Waggle session anymore by definition.
//
// Mattermost is intentionally NOT mentioned: delete_user only purges Waggle's
// stored token; the user's session at the Mattermost server itself is
// untouched. Keycloak end-session is also not claimed - whether the SSO
// session actually tears down depends on the realm's logout-confirmation
// settings, which we cannot guarantee for ZAD.

// SPA-routes don't update document.title automatically; do it here so screen
// readers announce the new page on arrival (WCAG 2.4.2).
onMounted(() => {
  document.title = 'Account verwijderd - Waggle';
});

const startLogin = () => {
  window.location.href = '/api/auth/login';
};
</script>

<template>
  <div :class="$style.container">
    <div :class="$style.card">
      <nldd-icon name="check-mark-circle" size="3xl" :class="$style.checkmark" aria-hidden="true" />
      <h1 :class="$style.title">Account verwijderd</h1>
      <p :class="$style.body">
        Je werkruimte en alle gekoppelde data zijn definitief verwijderd. Bedankt voor het
        gebruik van Waggle.
      </p>
      <nldd-button
        variant="primary"
        full-width="true"
        text="Inloggen met een ander account"
        @click="startLogin"
      />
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
  align-items: center;
  gap: var(--space-4);
  text-align: center;
}

.checkmark {
  color: var(--semantics-content-success-color, var(--semantics-content-color));
}

.title {
  font-size: var(--text-2xl);
  font-weight: var(--font-weight-bold);
  color: var(--semantics-content-color);
  margin: 0;
}

.body {
  color: var(--semantics-content-color);
  margin: 0;
}
</style>
