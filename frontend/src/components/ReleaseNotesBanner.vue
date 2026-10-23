<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { usePutSettings, useSettings } from '../api/hooks';
import {
  groupByDate,
  loadReleaseNotes,
  releaseDaysMarkdown,
  selectUnseenReleases,
} from '../lib/releaseNotes';
import SafeMarkdown from './SafeMarkdown.vue';

const RELEASES_PATH = '/nieuw-in-waggle';

const route = useRoute();
const router = useRouter();
const settings = useSettings();
const putSettings = usePutSettings();

const notes = loadReleaseNotes();
const newest = notes[0]?.version ?? null;

const expanded = ref(false);
let seeded = false;

const unseen = computed(() => {
  const s = settings.data.value;
  if (!s) return [];
  return selectUnseenReleases(notes, s.last_seen_release);
});

const source = computed(() => releaseDaysMarkdown(groupByDate(unseen.value), 3));

// That page shows every note itself.
const show = computed(() => unseen.value.length > 0 && route.path !== RELEASES_PATH);

// The count sits here rather than on the button, which has to stay short
// beside the second one.
const intro = computed(() =>
  unseen.value.length === 1
    ? 'Er is een nieuwe versie sinds je laatste bezoek.'
    : `Er zijn ${unseen.value.length} nieuwe versies sinds je laatste bezoek.`,
);

function dismiss() {
  if (newest) putSettings.mutate({ last_seen_release: newest });
}

// A row with no watermark was created after release notes shipped: a new user.
// Seed it so the next release does show. Self-healing if the write fails.
watchEffect(() => {
  const s = settings.data.value;
  if (!s || seeded || newest === null) return;
  if (s.last_seen_release === null) {
    seeded = true;
    putSettings.mutate({ last_seen_release: newest });
  }
});
</script>

<template>
  <div
    v-if="show"
    :class="['page-column', $style.wrap]"
  >
    <nldd-banner
      data-test="release-notes"
      variant="accent"
      text="Nieuw in Waggle"
      :supporting-text="expanded ? undefined : intro"
      :heading-level="2"
    >
      <SafeMarkdown
        v-if="expanded"
        tag="nldd-rich-text"
        data-test="release-notes-body"
        :source="source"
      />
      <!-- Last in the markup as well as on screen: slotted content keeps its
           light-DOM order for focus, wherever the shadow root paints it. -->
      <nldd-button
        v-if="expanded"
        slot="actions"
        data-test="release-notes-all"
        appearance="secondary"
        text="Lees wat er eerder nieuw was"
        @click="router.push(RELEASES_PATH)"
      />
      <nldd-button
        v-else
        slot="actions"
        data-test="release-notes-expand"
        appearance="primary"
        text="Bekijk wat er nieuw is"
        @click="expanded = true"
      />
      <nldd-button
        slot="actions"
        data-test="release-notes-dismiss"
        appearance="secondary"
        text="Verberg deze informatie"
        @click="dismiss"
      />
    </nldd-banner>
  </div>
</template>

<style module>
.wrap {
  padding-block: var(--primitives-space-16) var(--primitives-space-8);
}
</style>
