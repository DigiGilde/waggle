<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { getClientConfig } from '../api/config';

const route = useRoute();

const errorCode = computed(() => route.query.error as string | undefined);
const errorDescription = computed(() => route.query.error_description as string | undefined);
const errorMessage = computed(() => {
  if (!errorCode.value) return null;
  return errorDescription.value || errorCode.value;
});

const devLoginAvailable = ref(false);
const devLoginError = ref<string | null>(null);

// Build-time gate: the dev-login affordance only exists in the dev server
// and in builds explicitly opted in via VITE_DEV_LOGIN=1 (the preview
// container and the e2e stack). A real production `vite build` sets neither,
// so this is statically false and Vite drops the /api/config call entirely -
// no dev-login code or network request ships to prod.
const devLoginBuild = import.meta.env.DEV || import.meta.env.VITE_DEV_LOGIN === '1';

onMounted(async () => {
  if (!devLoginBuild) return;
  try {
    const cfg = await getClientConfig();
    devLoginAvailable.value = cfg.dev_login_available;
  } catch {
    devLoginAvailable.value = false;
  }
});

const startLogin = () => {
  window.location.href = '/api/auth/login';
};

const startDevLogin = async () => {
  devLoginError.value = null;
  try {
    const res = await fetch('/api/auth/login', { method: 'POST', credentials: 'include' });
    if (!res.ok) throw new Error(`${res.status}`);
    window.location.href = '/';
  } catch {
    devLoginError.value = 'Dev-login mislukt. Controleer of WAGGLE_DEV_SYNTHETIC_AUTH=1 is gezet.';
  }
};
</script>

<template>
  <div :class="[$style.container, 'full-vh']">
    <main :class="$style.card">
      <h1
        :class="$style.title"
        aria-label="Waggle"
      >
        <span
          :class="$style.logo"
          aria-hidden="true"
        >W</span>
        <span
          :class="$style.wordmark"
          aria-hidden="true"
        >aggle</span>
      </h1>
      <p :class="$style.subtitle">Persoonlijk command-centrum voor Mattermost</p>

      <nldd-banner
        v-if="errorMessage"
        variant="critical"
        size="sm"
        :text="errorMessage"
      />

      <nldd-button
        appearance="primary"
        width="full"
        text="Inloggen"
        @click="startLogin"
      />

      <template v-if="devLoginAvailable">
        <nldd-spacer size="4" />
        <nldd-button
          appearance="secondary"
          width="full"
          text="Inloggen als synthetic dev-user"
          @click="startDevLogin"
        />
        <nldd-banner
          v-if="devLoginError"
          variant="critical"
          size="sm"
          :text="devLoginError"
        />
      </template>
    </main>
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
  max-width: 480px;
  padding: var(--primitives-space-32);
  background: var(--semantics-surfaces-base-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--semantics-surfaces-corner-radius);
  box-shadow: var(--primitives-box-shadows-level-3);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
  text-align: center;
}

.title {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--primitives-space-4);
  margin: 0;
  color: var(--semantics-content-color);
  /* The header's logo, at the same size on every breakpoint (TopNav). */
  font: var(--primitives-font-display-3-sm);
}

.logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--primitives-space-32);
  height: var(--primitives-space-32);
  background: var(--semantics-links-color);
  color: var(--color-primary-fg);
  border-radius: var(--primitives-corner-radius-sm);
  /* Size and line height are the wordmark's, so the W and "aggle" share a
     baseline. White on blue reads thinner than the word, hence the weight. */
  font-weight: var(--primitives-font-weight-display-extra-bold);
}

.wordmark {
  letter-spacing: -0.01em;
}

@media (min-width: 641px) {
  .title { font: var(--primitives-font-display-3-md); }
}

@media (min-width: 1008px) {
  .title { font: var(--primitives-font-display-3-lg); }

  .logo {
    width: var(--primitives-space-40);
    height: var(--primitives-space-40);
  }
}

.subtitle {
  color: var(--semantics-content-color);
  margin-top: calc(var(--primitives-space-8) * -1);
  margin-bottom: 0;
}
</style>
