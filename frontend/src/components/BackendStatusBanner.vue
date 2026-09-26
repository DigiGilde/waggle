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
      return { message: 'Storing: Waggle is tijdelijk niet bereikbaar' };
    }
    if (err.status >= 500) {
      return { message: `Storing: onverwachte fout in Waggle (HTTP ${err.status})` };
    }
    // 4xx other than 401/403 - shouldn't happen on /me, but show generic.
    return null;
  }
  // Network error / fetch failure / timeout: not an ApiError.
  return { message: 'Geen verbinding met Waggle - controleer je netwerk' };
}

const banner = computed<BannerCopy | null>(() => {
  if (!me.isError.value || !me.error.value) return null;
  return classifyError(me.error.value);
});
</script>

<template>
  <nldd-status-bar
    v-if="banner"
    variant="critical"
    :text="banner.message"
    data-testid="backend-status-banner"
  />
</template>
