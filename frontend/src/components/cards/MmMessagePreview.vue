<!--
  A short, non-interactive preview of a Mattermost message, for a row that is
  itself the click target (a concept, a queued reply). Mentions resolve to a
  name like everywhere else, but as text: a button may not nest a button.
-->
<script setup lang="ts">
import { computed } from 'vue';

import { useMentionMap } from '../../composables/useMessageMentions';
import { renderSafeMarkdown } from '../../lib/markdown';

const props = defineProps<{
  message: string;
  accountId: string | null | undefined;
  channelId: string | null | undefined;
}>();

// The slice keeps DOMPurify's parse-cost bounded; visual truncation lives in
// the caller's CSS.
const text = computed(() => props.message.slice(0, 500));

const mentions = useMentionMap({
  accountId: () => props.accountId,
  channelId: () => props.channelId,
  texts: () => [text.value],
  permalink: () => null,
  scheme: () => 'https',
});

const html = computed(() =>
  renderSafeMarkdown(text.value, mentions.value, props.accountId, { interactiveMentions: false }),
);
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -- html is renderSafeMarkdown() output, which runs DOMPurify -->
  <div v-html="html" />
</template>
