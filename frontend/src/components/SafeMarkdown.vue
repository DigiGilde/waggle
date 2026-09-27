<!--
  The one place in the app that binds v-html. Markdown goes in, and what comes
  out has been through renderSafeMarkdown(), which ends in DOMPurify. eslint
  refuses v-html everywhere else (see eslint.config.js), so rendering markdown
  means using this. Keep the template a single element: a comment beside it is a
  second root node in dev builds, and class and $el stop reaching the element.

  A template ref on it yields the component; `$el` is the rendered element.
-->
<script setup lang="ts">
import { computed } from 'vue';

import { renderSafeMarkdown } from '../lib/markdown';
import type { MentionMap } from '../lib/mentions';

const props = withDefaults(
  defineProps<{
    source: string;
    /** Resolved `@username` tokens become names; absent means none are touched. */
    mentions?: MentionMap;
    /** Scopes custom emoji to the account's server. */
    accountId?: string | null;
    /** False draws a resolved name as text, for markup inside a button. */
    interactiveMentions?: boolean;
    /** `nldd-rich-text` only styles its direct children, so it has to be the
     *  element the HTML lands in, not a wrapper around it. */
    tag?: 'div' | 'nldd-rich-text';
  }>(),
  { interactiveMentions: true, tag: 'div' },
);

const html = computed(() =>
  renderSafeMarkdown(props.source, props.mentions, props.accountId, {
    interactiveMentions: props.interactiveMentions,
  }),
);
</script>

<template>
  <nldd-rich-text
    v-if="tag === 'nldd-rich-text'"
    v-html="html"
  />
  <div
    v-else
    v-html="html"
  />
</template>
