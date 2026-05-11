<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, RouterLink } from 'vue-router';

import { useAccounts, useMe } from '../api/hooks';

const ROUTES_WITH_BANNER = new Set(['/', '/leeslijst']);

const accounts = useAccounts();
const me = useMe();
const route = useRoute();

const mattermost = computed(
  () => accounts.data.value?.accounts.find((a) => a.provider === 'mattermost'),
);

const showStatusBanner = computed(() => {
  if (!ROUTES_WITH_BANNER.has(route.path)) return false;
  const status = mattermost.value?.status;
  return status === 'expired' || status === 'error';
});

const showDryRunBanner = computed(() => me.data.value?.dry_run === true);

// Show an info banner when authenticated with accepted terms but no MM account linked.
// Only visible on the main content routes (not on settings or onboarding pages).
const showNoAccountBanner = computed(() => {
  if (!ROUTES_WITH_BANNER.has(route.path)) return false;
  if (!me.data.value?.authenticated) return false;
  if (!me.data.value?.terms_accepted) return false;
  // accounts still loading: don't flash the banner prematurely
  if (accounts.isLoading.value) return false;
  // mattermost undefined = not returned from API at all; null-like = not connected
  return !mattermost.value?.connected;
});

const statusMessage = computed(() => {
  if (mattermost.value?.status === 'expired') {
    return 'Je Mattermost-token is verlopen. Synchroniseren van Mattermost staat stil totdat je een nieuwe token koppelt.';
  }
  return 'Mattermost-koppeling geeft een fout. Synchroniseren van Mattermost staat stil totdat dit is opgelost.';
});
</script>

<template>
  <div
    v-if="showDryRunBanner"
    :class="[$style.banner, $style.bannerInfo]"
    role="status"
    aria-live="polite"
  >
    <nldd-icon name="info" :class="$style.icon" size="lg" aria-hidden="true" />
    <span :class="$style.text">
      Test-modus: schrijfacties naar Mattermost zijn geblokkeerd (<code>WAGGLE_DRY_RUN=1</code>). Sync (lezen), avatars en lokale wijzigingen werken normaal.
    </span>
  </div>

  <div
    v-if="showStatusBanner"
    :class="[$style.banner, $style.bannerWarning]"
    role="status"
    aria-live="polite"
  >
    <nldd-icon name="exclamation-triangle" :class="$style.icon" size="lg" aria-hidden="true" />
    <span :class="$style.text">{{ statusMessage }}</span>
    <RouterLink to="/instellingen" :class="$style.link">
      Instellingen openen
    </RouterLink>
  </div>

  <div
    v-else-if="showNoAccountBanner"
    :class="[$style.banner, $style.bannerInfo]"
    role="status"
    aria-live="polite"
  >
    <nldd-icon name="info" :class="$style.icon" size="lg" aria-hidden="true" />
    <span :class="$style.text">
      Je hebt nog geen Mattermost-account verbonden.
      <RouterLink to="/instellingen" :class="$style.link">Verbind nu</RouterLink>
      om kaarten te zien.
    </span>
  </div>
</template>

<style module>
.banner {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-4);
  font-size: var(--text-sm);
  text-align: center;
  border-bottom: 1px solid;
}

.bannerWarning {
  background: var(--color-warning-bg);
  color: var(--color-warning);
  border-bottom-color: var(--color-warning);
}

.bannerInfo {
  background: var(--color-info-bg);
  /* NLDD-content-color guarantees AA contrast on any tinted-bg surface;
   * the icon + border keep the info-blue visual cue separately. */
  color: var(--semantics-content-color);
  border-bottom-color: var(--semantics-links-color);
}

.bannerInfo .icon {
  color: var(--semantics-links-color);
}

.bannerInfo code {
  font-family: var(--font-mono);
  font-size: 0.9em;
  background: rgba(0, 0, 0, 0.05);
  padding: 1px 4px;
  border-radius: var(--radius-sm);
}

.icon {
  flex-shrink: 0;
}

.text {
  min-width: 0;
}

.link {
  color: inherit;
  text-decoration: underline;
  white-space: nowrap;
  font-weight: var(--font-weight-medium);
}

.link:hover {
  text-decoration: none;
}

@media (max-width: 480px) {
  .banner {
    flex-wrap: wrap;
  }
}
</style>
