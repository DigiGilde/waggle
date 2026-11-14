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

      <!-- Always-in-DOM alert region. role=alert + aria-live=polite must be
           present at hydration so screen readers register the live region
           up front; the error itself toggles via v-if inside the wrapper.
           WCAG 2.1 4.1.3. -->
      <div
        role="alert"
        aria-live="polite"
        :class="$style.alertRegion"
      >
        <div
          v-if="errorMessage"
          :class="$style.error"
        >
          <nldd-icon
            icon="exclamation-triangle"
            size="16"
            aria-hidden="true"
          />
          <span>{{ errorMessage }}</span>
        </div>
      </div>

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
        <div
          role="alert"
          aria-live="polite"
          :class="$style.alertRegion"
        >
          <div
            v-if="devLoginError"
            :class="$style.error"
          >
            <nldd-icon
              icon="exclamation-triangle"
              size="16"
              aria-hidden="true"
            />
            <span>{{ devLoginError }}</span>
          </div>
        </div>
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
}

.logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  background: var(--semantics-links-color);
  color: var(--color-primary-fg);
  border-radius: var(--primitives-corner-radius-sm);
  font-size: var(--primitives-font-size-200);
  font-weight: var(--primitives-font-weight-body-bold);
}

.wordmark {
  font-size: var(--primitives-font-size-300);
  font-weight: var(--primitives-font-weight-body-bold);
  letter-spacing: -0.01em;
}

.subtitle {
  color: var(--semantics-content-color);
  margin-top: calc(var(--primitives-space-8) * -1);
  margin-bottom: 0;
}

/* Empty alert region drops out of the flex flow so it doesn't add a gap
 * above the inloggen-button when there is no error to show. */
.alertRegion:empty { display: none; }

.error {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  background: var(--color-danger-bg);
  color: var(--semantics-content-critical-color);
  --context-content-color: var(--semantics-content-critical-color);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  border-radius: var(--primitives-corner-radius-sm);
  text-align: left;
}
</style>
