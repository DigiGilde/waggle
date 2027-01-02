<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { useAccounts, useMe } from '../api/hooks';

const ROUTES_WITH_BANNER = new Set<unknown>([
  'postvak', 'meelezen', 'nog-te-doen', 'reading-list', 'channels', 'channel-team', 'channel',
]);

const accounts = useAccounts();
const me = useMe();
const route = useRoute();
const router = useRouter();

const mattermostAccounts = computed(
  () => accounts.data.value?.accounts.filter((a) => a.provider === 'mattermost') ?? [],
);

const connectedCount = computed(
  () => mattermostAccounts.value.filter((a) => a.connected).length,
);

const affectedAccounts = computed(() =>
  mattermostAccounts.value.filter(
    (a) => a.status === 'expired' || a.status === 'error',
  ),
);

const showStatusBanner = computed(() => {
  if (!ROUTES_WITH_BANNER.has(route.name)) return false;
  return affectedAccounts.value.length > 0;
});

// Show an info banner when authenticated with accepted terms but no MM account linked.
// Only visible on the main content routes (not on settings or onboarding pages).
const showNoAccountBanner = computed(() => {
  if (!ROUTES_WITH_BANNER.has(route.name)) return false;
  if (!me.data.value?.authenticated) return false;
  if (!me.data.value?.terms_accepted) return false;
  // accounts still loading: don't flash the banner prematurely
  if (accounts.isLoading.value) return false;
  // no connected Mattermost server at all
  return connectedCount.value === 0;
});

const statusMessage = computed(() => {
  const affected = affectedAccounts.value;
  // Multiple servers connected: name which one(s) are affected so the user
  // knows where to look.
  if (connectedCount.value > 1 && affected.length > 0) {
    const names = affected.map((a) => a.label).join(', ');
    return {
      text: `De Mattermost-koppeling met ${names} geeft een probleem.`,
      supporting: 'Synchroniseren met deze server(s) staat stil totdat dit is opgelost.',
    };
  }
  if (affected[0]?.status === 'expired') {
    return {
      text: 'Je Mattermost-token is verlopen.',
      supporting: 'Synchroniseren van Mattermost staat stil totdat je een nieuwe token koppelt.',
    };
  }
  return {
    text: 'De Mattermost-koppeling geeft een fout.',
    supporting: 'Synchroniseren van Mattermost staat stil totdat dit is opgelost.',
  };
});
</script>

<template>
  <div
    v-if="showStatusBanner || showNoAccountBanner"
    :class="['page-column', $style.wrap]"
  >
    <nldd-banner
      v-if="showStatusBanner"
      variant="warning"
      size="sm"
      :text="statusMessage.text"
      :supporting-text="statusMessage.supporting"
      data-testid="mm-status-banner"
    >
      <nldd-button
        slot="actions"
        appearance="secondary"
        text="Instellingen openen"
        @click="router.push('/instellingen')"
      />
    </nldd-banner>

    <nldd-banner
      v-else
      variant="accent"
      size="sm"
      text="Je hebt nog geen Mattermost-account verbonden."
      supporting-text="Verbind een account om kaarten te zien."
      data-testid="mm-no-account-banner"
    >
      <nldd-button
        slot="actions"
        appearance="secondary"
        text="Verbind nu"
        @click="router.push('/instellingen')"
      />
    </nldd-banner>
  </div>
</template>

<style module>
.wrap {
  padding-block: var(--primitives-space-16) var(--primitives-space-8);
}
</style>
