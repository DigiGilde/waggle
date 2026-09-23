<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue';

import { usePutSettings, useSettings } from '../api/hooks';
import { calverToDate } from '../lib/calver';
import { renderSafeMarkdown } from '../lib/markdown';
import { loadReleaseNotes, selectUnseenReleases } from '../lib/releaseNotes';

const settings = useSettings();
const putSettings = usePutSettings();

const notes = loadReleaseNotes();
const newest = notes[0]?.version ?? null;

const expanded = ref(false);
// Earlier releases come back one at a time, not all at once.
const shownEarlier = ref(0);
let seeded = false;

const unseen = computed(() => {
  const s = settings.data.value;
  if (!s) return [];
  return selectUnseenReleases(notes, s.last_seen_release);
});

const earlier = computed(() => notes.filter((n) => !unseen.value.includes(n)));

const revealed = computed(() => earlier.value.slice(0, shownEarlier.value));

const visible = computed(() => [...unseen.value, ...revealed.value]);

const hasMore = computed(() => shownEarlier.value < earlier.value.length);

const show = computed(() => unseen.value.length > 0);

// The count sits here rather than on the button, which has to stay short
// beside the second one.
const intro = computed(() =>
  unseen.value.length === 1
    ? 'Er is een nieuwe versie sinds je laatste bezoek.'
    : `Er zijn ${unseen.value.length} nieuwe versies sinds je laatste bezoek.`,
);

const moreLabel = computed(() => {
  const next = earlier.value[shownEarlier.value];
  return next ? `Laat ${formatDate(next.version)} ook zien` : '';
});

function formatDate(version: string): string {
  return calverToDate(version).toLocaleDateString('nl-NL', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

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
      <div
        v-if="expanded"
        data-test="release-notes-body"
      >
        <section
          v-for="(note, i) in visible"
          :key="note.version"
          :class="$style.release"
          :data-test="i >= unseen.length ? 'release-notes-earlier' : undefined"
        >
          <nldd-title
            :size="4"
            :class="i > 0 && $style.ruled"
          >
            <h3>{{ formatDate(note.version) }}</h3>
          </nldd-title>
          <!-- eslint-disable-next-line vue/no-v-html -- sanitized by renderSafeMarkdown -->
          <div
            class="wg-prose"
            v-html="renderSafeMarkdown(note.body)"
          />
        </section>
        <nldd-button
          v-if="hasMore"
          data-test="release-notes-more"
          variant="secondary"
          :text="moreLabel"
          :class="$style.more"
          @click="shownEarlier++"
        />
      </div>
      <!-- Both last in the markup as well as on screen: slotted content keeps
           its light-DOM order for focus, wherever the shadow root paints it.
           Opening is one way, so the first button goes once it is done. -->
      <nldd-button
        v-if="!expanded"
        slot="actions"
        data-test="release-notes-expand"
        variant="primary"
        text="Bekijk wat er nieuw is"
        @click="expanded = true"
      />
      <nldd-button
        slot="actions"
        data-test="release-notes-dismiss"
        variant="secondary"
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

.more {
  margin-block-start: var(--primitives-space-24);
}

.release + .release {
  margin-block-start: var(--primitives-space-32);
}

/* Only between releases: the first one opens right under the banner heading. */
.ruled {
  border-block-start: var(--semantics-dividers-thickness) solid var(--semantics-dividers-color);
  padding-block-start: var(--primitives-space-16);
}

.release :global(p),
.release :global(ul) {
  margin: 0;
}

/* A step-by-step list inside a change: keep it clear of the text above it. */
.release :global(p + ul) {
  margin-block-start: var(--primitives-space-8);
  padding-inline-start: var(--primitives-space-24);
}

.release :global(ul + p) {
  margin-block-start: var(--primitives-space-8);
}
</style>
