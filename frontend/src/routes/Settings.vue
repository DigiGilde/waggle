<script setup lang="ts">
import { ref } from 'vue';

import type { Settings } from '../types/api';
import { usePutSettings, useSettings } from '../api/hooks';
import AccountDeletePanel from '../components/settings/AccountDeletePanel.vue';
import AccountPanel from '../components/settings/AccountPanel.vue';
import ExportPanel from '../components/settings/ExportPanel.vue';
import HiddenChannelsPanel from '../components/settings/HiddenChannelsPanel.vue';
import ImportPanel from '../components/settings/ImportPanel.vue';
import PageShell from '../components/PageShell.vue';
import PreferencesPanel from '../components/settings/PreferencesPanel.vue';
import RetentionPanel from '../components/settings/RetentionPanel.vue';

const settings = useSettings();

/**
 * One saver per panel. Both panels write to the same endpoint, but sharing a
 * single mutation makes them share its state too: saving in Voorkeuren then
 * showed "Opslaan..." under Automatisch opruimen as well, and a failure would
 * have put the notice under both.
 *
 * The last patch is kept because these panels save on change - re-picking the
 * same value fires no change event, so a failure would otherwise leave nothing
 * to press.
 */
function useSettingsSaver() {
  const mutation = usePutSettings();
  const lastPatch = ref<Partial<Settings> | null>(null);

  return {
    save: (patch: Partial<Settings>) => {
      lastPatch.value = patch;
      mutation.mutate(patch);
    },
    retry: () => {
      if (lastPatch.value) mutation.mutate(lastPatch.value);
    },
    pending: mutation.isPending,
    // Offline, TanStack pauses the mutation instead of failing it: it never
    // starts, so there is no error - only a wait that resolves itself when the
    // connection returns. "Opslaan..." would be a lie there.
    paused: mutation.isPaused,
    failed: mutation.isError,
  };
}

const voorkeuren = useSettingsSaver();
const opruimen = useSettingsSaver();
</script>

<template>
  <PageShell title="Instellingen">
    <template #sections>
      <div :class="$style.body">
        <div :class="$style.titleRow">
          <nldd-title size="display-3">
            <h1 id="page-title">Instellingen</h1>
          </nldd-title>
        </div>

        <nldd-simple-section
          :class="$style.section"
          aria-labelledby="sec-prefs"
        >
          <nldd-title
            slot="header"
            size="display-4"
          >
            <h2 id="sec-prefs">Voorkeuren</h2>
          </nldd-title>
          <nldd-card>
            <PreferencesPanel
              v-if="settings.data.value"
              :value="settings.data.value"
              :on-change="voorkeuren.save"
              :on-retry="voorkeuren.retry"
              :pending="voorkeuren.pending.value"
              :paused="voorkeuren.paused.value"
              :failed="voorkeuren.failed.value"
            />
          </nldd-card>
        </nldd-simple-section>

        <nldd-simple-section
          :class="$style.section"
          aria-labelledby="sec-account"
        >
          <nldd-title
            slot="header"
            size="display-4"
          >
            <h2 id="sec-account">Mattermost-koppeling</h2>
          </nldd-title>
          <nldd-card>
            <AccountPanel provider="mattermost" />
          </nldd-card>
        </nldd-simple-section>

        <nldd-simple-section
          :class="$style.section"
          aria-labelledby="sec-hidden"
        >
          <nldd-title
            slot="header"
            size="display-4"
          >
            <h2 id="sec-hidden">Verborgen kanalen</h2>
          </nldd-title>
          <nldd-card>
            <HiddenChannelsPanel />
          </nldd-card>
        </nldd-simple-section>
        <nldd-simple-section
          :class="$style.section"
          aria-labelledby="sec-data"
        >
          <nldd-title
            slot="header"
            size="display-4"
          >
            <h2 id="sec-data">Mijn data</h2>
          </nldd-title>
          <nldd-card>
            <ExportPanel />
          </nldd-card>
          <nldd-spacer
            size="16"
            direction="vertical"
          />
          <nldd-card>
            <ImportPanel mode="settings" />
          </nldd-card>
        </nldd-simple-section>

        <nldd-simple-section
          :class="$style.section"
          aria-labelledby="sec-retention"
        >
          <nldd-title
            slot="header"
            size="display-4"
          >
            <h2 id="sec-retention">Automatisch opruimen</h2>
          </nldd-title>
          <nldd-card>
            <RetentionPanel
              v-if="settings.data.value"
              :value="settings.data.value"
              :on-change="opruimen.save"
              :on-retry="opruimen.retry"
              :pending="opruimen.pending.value"
              :paused="opruimen.paused.value"
              :failed="opruimen.failed.value"
            />
          </nldd-card>
        </nldd-simple-section>

        <nldd-simple-section
          :class="$style.section"
          aria-labelledby="sec-delete"
        >
          <nldd-title
            slot="header"
            size="display-4"
          >
            <h2 id="sec-delete">Account verwijderen</h2>
          </nldd-title>
          <nldd-card>
            <AccountDeletePanel />
          </nldd-card>
        </nldd-simple-section>
      </div>
    </template>
  </PageShell>
</template>

<style module>
.body {
  /* nldd-simple-section adds 32-48px padding-inline; max-width 720px lands
     content at ~640-672px (the original width). */
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  /* nldd-simple-section pads by the container named page-container, which is
     nldd-page's; there is none here, so this box stands in. The titleRow below
     measures the same box. */
  container: page-container / inline-size;
}

.titleRow {
  /* nldd-simple-section pads with the page-sections gutter tokens; consume
     the same tokens so the h1 aligns with the section headers below and
     tracks NLDD updates. */
  padding: var(--primitives-space-8) var(--semantics-page-sections-sm-margin-inline) 0;
}
@container (min-width: 641px) {
  .titleRow { padding-inline: var(--semantics-page-sections-md-margin-inline); }
}

/* nldd-card delegates padding/layout to its slot content. Apply a uniform
   padding + flex-stack to whatever each card on this page wraps. */
.body nldd-card > * {
  padding: var(--primitives-space-24);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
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
</style>
