<script setup lang="ts">
import { computed } from 'vue';

import { type MmScheme, parseMmLinks } from '../../lib/mmLinks';
import type { MattermostSourceData } from '../../types/api';

const props = defineProps<{
  sd: MattermostSourceData;
  scheme: MmScheme;
  server?: string | null;
  serverUrl?: string | null;
}>();

function channelLabel(sd: MattermostSourceData): string {
  if (sd.channel_display_name) return sd.channel_display_name;
  return `#${sd.channel_name}`;
}

const mmLinks = computed(() => parseMmLinks(props.sd, props.scheme));
const isDm = computed(() => props.sd.channel_type === 'D');
</script>

<template>
  <template v-if="server">
    <a
      v-if="serverUrl"
      :href="serverUrl"
      target="_blank"
      rel="noopener noreferrer"
      :class="$style.sourceLink"
      @click.stop
      @pointerdown.stop
    >{{ server }}</a>
    <span v-else>{{ server }}</span>
    <span :class="$style.crumbSep" aria-hidden="true">&gt;</span>
  </template>
  <template v-if="isDm">{{ `@${sd.author_username}` }}</template>
  <template v-else>
    <template v-if="sd.team_name">
      <a
        v-if="mmLinks?.teamUrl"
        :href="mmLinks.teamUrl"
        target="_blank"
        rel="noopener noreferrer"
        :class="$style.sourceLink"
        @click.stop
        @pointerdown.stop
      >{{ sd.team_name }}</a>
      <template v-else>{{ sd.team_name }}</template>
      <span :class="$style.crumbSep" aria-hidden="true">&gt;</span>
    </template>
    <a
      v-if="mmLinks?.channelUrl"
      :href="mmLinks.channelUrl"
      target="_blank"
      rel="noopener noreferrer"
      :class="$style.sourceLink"
      @click.stop
      @pointerdown.stop
    >{{ channelLabel(sd) }}</a>
    <template v-else>{{ channelLabel(sd) }}</template>
    <template v-if="sd.thread_root_id">
      <span :class="$style.crumbSep" aria-hidden="true">&gt;</span>
      <span :class="$style.threadCrumb">thread</span>
    </template>
  </template>
</template>

<style module>
.sourceLink {
  color: var(--semantics-content-secondary-color);
  text-decoration: none;
}
.sourceLink:hover {
  color: var(--semantics-links-color);
  text-decoration: underline;
}

.crumbSep {
  color: var(--semantics-content-secondary-color);
  margin: 0 4px;
  opacity: 0.6;
}

.threadCrumb {
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}
</style>
