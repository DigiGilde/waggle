<script setup lang="ts">
import { watchEffect } from 'vue';

import { usePutSettings, useSettings } from '../api/hooks';
import PageShell from '../components/PageShell.vue';
import SafeMarkdown from '../components/SafeMarkdown.vue';
import {
  groupByDate,
  loadReleaseNotes,
  releaseDaysMarkdown,
  selectUnseenReleases,
} from '../lib/releaseNotes';

const settings = useSettings();
const putSettings = usePutSettings();

const notes = loadReleaseNotes();
const source = releaseDaysMarkdown(groupByDate(notes), 2);
const newest = notes[0]?.version ?? null;
let marked = false;

// Everything is on this page, so the banner has nothing left to announce.
watchEffect(() => {
  const s = settings.data.value;
  if (!s || marked || newest === null) return;
  if (selectUnseenReleases(notes, s.last_seen_release).length > 0) {
    marked = true;
    putSettings.mutate({ last_seen_release: newest });
  }
});
</script>

<template>
  <PageShell title="Nieuw in Waggle">
    <div class="page-column">
      <nldd-container
        layout="stack"
        gap="16"
        padding-top="8"
        padding-bottom="24"
      >
        <nldd-title size="display-3">
          <h1 id="page-title">Nieuw in Waggle</h1>
        </nldd-title>
        <p>Wat er in elke versie van Waggle is veranderd, de nieuwste bovenaan.</p>
        <SafeMarkdown
          tag="nldd-rich-text"
          data-test="release-notes-page"
          :source="source"
        />
      </nldd-container>
    </div>
  </PageShell>
</template>
