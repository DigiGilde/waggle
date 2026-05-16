<script setup lang="ts">
import { computed } from 'vue';
import { useAccounts, usePutSettings, useSettings } from '../api/hooks';
import AccountDeletePanel from '../components/settings/AccountDeletePanel.vue';
import AccountPanel from '../components/settings/AccountPanel.vue';
import ExportPanel from '../components/settings/ExportPanel.vue';
import ImportPanel from '../components/settings/ImportPanel.vue';
import PreferencesPanel from '../components/settings/PreferencesPanel.vue';
import SyncPanel from '../components/settings/SyncPanel.vue';
import TopNav from '../components/topnav/TopNav.vue';

const accounts = useAccounts();
const settings = useSettings();
const putSettings = usePutSettings();

const mattermost = computed(
  () => accounts.data.value?.accounts.find((a) => a.provider === 'mattermost'),
);
</script>

<template>
  <nldd-page sticky-header :class="$style.page">
    <TopNav slot="header" />

    <div :class="$style.body">
      <nldd-simple-section :class="$style.section" aria-labelledby="sec-account">
        <nldd-title slot="header" size="4">
          <h2 id="sec-account">Mattermost-koppeling</h2>
        </nldd-title>
        <nldd-card>
          <p v-if="accounts.isLoading.value" :class="$style.muted">Laden...</p>
          <AccountPanel
            v-else
            provider="mattermost"
            :account="mattermost"
          />
        </nldd-card>
      </nldd-simple-section>

      <nldd-simple-section :class="$style.section" aria-labelledby="sec-prefs">
        <nldd-title slot="header" size="4">
          <h2 id="sec-prefs">Voorkeuren</h2>
        </nldd-title>
        <nldd-card>
          <PreferencesPanel
            v-if="settings.data.value"
            :value="settings.data.value"
            :on-change="(patch) => putSettings.mutate(patch)"
            :pending="putSettings.isPending.value"
          />
        </nldd-card>
      </nldd-simple-section>

      <nldd-simple-section :class="$style.section" aria-labelledby="sec-data">
        <nldd-title slot="header" size="4">
          <h2 id="sec-data">Mijn data</h2>
        </nldd-title>
        <nldd-card>
          <ExportPanel />
        </nldd-card>
        <nldd-spacer size="16" direction="vertical" />
        <nldd-card>
          <ImportPanel mode="settings" />
        </nldd-card>
      </nldd-simple-section>

      <nldd-simple-section :class="$style.section" aria-labelledby="sec-sync">
        <nldd-title slot="header" size="4">
          <h2 id="sec-sync">Sync</h2>
        </nldd-title>
        <nldd-card>
          <SyncPanel />
        </nldd-card>
      </nldd-simple-section>

      <nldd-simple-section :class="$style.section" aria-labelledby="sec-delete">
        <nldd-title slot="header" size="4">
          <h2 id="sec-delete">Account verwijderen</h2>
        </nldd-title>
        <nldd-card>
          <AccountDeletePanel />
        </nldd-card>
      </nldd-simple-section>
    </div>
  </nldd-page>
</template>

<style module>
.page {
  min-height: 100vh;
  min-height: 100svh;
  background: var(--semantics-surfaces-background-color);
}

.body {
  /* nldd-simple-section adds 32-48px padding-inline; max-width 720px lands
     content at ~640-672px (the original width). */
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;

  /* nldd-card defaults to corner-radius-none. Round all cards on this page. */
  --components-card-corner-radius: var(--primitives-corner-radius-md);
}

/* nldd-card delegates padding/layout to its slot content. Apply a uniform
   padding + flex-stack to whatever each card on this page wraps. */
.body nldd-card > * {
  padding: var(--space-6);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.section {
  /* Override NLDD's section spacing for this page; defaults are too airy. */
  --semantics-page-sections-sm-margin-block: var(--primitives-space-12);
  --semantics-page-sections-md-margin-block: var(--primitives-space-16);
  --semantics-page-sections-lg-margin-block: var(--primitives-space-16);
  --semantics-page-sections-sm-gap: var(--primitives-space-8);
  --semantics-page-sections-md-gap: var(--primitives-space-12);
  --semantics-page-sections-lg-gap: var(--primitives-space-12);
}

.muted {
  color: var(--semantics-content-secondary-color);
}
</style>
