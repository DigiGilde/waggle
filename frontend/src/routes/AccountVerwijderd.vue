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
  <div :class="[$style.container, 'full-vh']">
    <div :class="$style.card">
      <nldd-icon name="check-mark-circle" size="48" :class="$style.checkmark" aria-hidden="true" />
      <h1 :class="$style.title">Account verwijderd</h1>
      <p :class="$style.body">
        Je werkruimte en alle gekoppelde data zijn definitief verwijderd. Bedankt voor het
        gebruik van Waggle.
      </p>
      <nldd-button
        variant="primary"
        width="full"
        text="Inloggen met een ander account"
        @click="startLogin"
      />
    </div>
  </div>
</template>

<style module>
.container {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 12vh var(--primitives-space-16) var(--primitives-space-16);
  background: var(--semantics-surfaces-base-background-color);
}

.card {
  width: 100%;
  max-width: 440px;
  padding: var(--primitives-space-32);
  background: var(--semantics-surfaces-base-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-md);
  box-shadow: var(--primitives-box-shadows-level-3);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--primitives-space-16);
  text-align: center;
}

.checkmark {
  color: var(--semantics-content-success-color, var(--semantics-content-color));
}

.title {
  font-size: var(--primitives-font-size-300);
  font-weight: var(--primitives-font-weight-body-bold);
  color: var(--semantics-content-color);
  margin: 0;
}

.body {
  color: var(--semantics-content-color);
  margin: 0;
}
</style>
