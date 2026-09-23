<!--
  App-wide banner that appears when the backend is unreachable or returns
  a 5xx error. Observes `useMe()` (the most fundamental query: every page
  fires it) and reads its error state.

  Why this exists: without this banner, a 503 on /api/auth/me leaves the
  login page blank - the user sees no indication that the backend is
  unhealthy. The browser logs `Failed to load resource: 503` to the
  DevTools console, but eindgebruikers never see that.

  Mounted before <RouterView> in App.vue so it shows on every route,
  including /inloggen.
-->
<script setup lang="ts">
import { computed } from 'vue';

import { useMe } from '../api/hooks';
import { ApiError } from '../api/client';

const me = useMe();

interface BannerCopy {
  message: string;
}

/**
 * Map a useMe() error to the banner-message we want to show.
 *
 * Return null when the error is NOT a banner-trigger:
 * - 401 = "not logged in", which is the expected state on /inloggen
 * - 403 = "forbidden", a feature-specific authorisation result; the
 *   feature itself should surface its own message
 */
function classifyError(err: Error): BannerCopy | null {
  if (err instanceof ApiError) {
    if (err.status === 401 || err.status === 403) return null;
    if (err.status === 503) {
      return {
        message:
          'De Waggle-achterkant is tijdelijk niet bereikbaar. Probeer het over enkele minuten opnieuw.',
      };
    }
    if (err.status >= 500) {
      return { message: `Onverwachte fout in Waggle (HTTP ${err.status}). Probeer het later opnieuw.` };
    }
    // 4xx other than 401/403 - shouldn't happen on /me, but show generic.
    return null;
  }
  // Network error / fetch failure / timeout: not an ApiError.
  return { message: 'Verbinding met Waggle mislukt. Controleer je netwerk en probeer opnieuw.' };
}

const banner = computed<BannerCopy | null>(() => {
  if (!me.isError.value || !me.error.value) return null;
  return classifyError(me.error.value);
});
</script>

<template>
  <div
    v-if="banner"
    :class="[$style.banner, $style.bannerError]"
    role="status"
    aria-live="polite"
    data-testid="backend-status-banner"
  >
    <nldd-icon
      name="exclamation-triangle"
      :class="$style.icon"
      size="20"
      aria-hidden="true"
    />
    <span :class="$style.text">{{ banner.message }}</span>
  </div>
</template>

<style module>
.banner {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-8) var(--primitives-space-16);
  text-align: center;
  border-bottom: 1px solid;
}

.bannerError {
  background: var(--color-danger-bg, var(--color-warning-bg));
  color: var(--color-danger, var(--color-warning));
  border-bottom-color: var(--color-danger, var(--color-warning));
}

.icon {
  flex-shrink: 0;
}

.text {
  min-width: 0;
}
</style>
