<!--
  @-mention list: the rows the typeahead in NlddMarkdownEditor renders.
-->
<script setup lang="ts">
import { ref, watch } from 'vue';

import type { MentionCandidate } from '../../../types/api';
import { initials } from '../../cards/cardViewUtils';
import styles from './MentionDropdown.module.css';

const props = defineProps<{
  items: MentionCandidate[];
  selectedIndex: number;
  accountId: string | null;
  /** Whether the user has typed something after the `@`. */
  hasQuery: boolean;
  listboxId: string;
}>();
const emit = defineEmits<{ pick: [item: MentionCandidate] }>();

/** Ids whose avatar request failed; fall back to initials. */
const broken = ref<Set<string>>(new Set());
watch(
  () => props.items,
  () => broken.value.clear(),
);

function avatarSrc(item: MentionCandidate): string {
  const v = item.avatar_version ? String(item.avatar_version) : '';
  return `/api/mm/avatar/${item.id}?v=${v}&account_id=${props.accountId}`;
}
</script>

<template>
  <div :class="styles.dropdown">
    <ul
      :id="listboxId"
      :class="styles.list"
      role="listbox"
      aria-label="Mention-suggesties"
    >
      <li
        v-for="(item, index) in items"
        :id="`${listboxId}-opt-${index}`"
        :key="item.id"
        :class="[styles.item, index === selectedIndex ? styles.itemSelected : '']"
        role="option"
        :aria-selected="index === selectedIndex"
        @mousedown.prevent="emit('pick', item)"
      >
        <!-- The avatar proxy needs account_id; without it the request 422s, so
             render initials straight away instead of a doomed <img>. -->
        <img
          v-if="accountId && !broken.has(item.id)"
          :class="styles.avatar"
          alt=""
          loading="lazy"
          :src="avatarSrc(item)"
          @error="broken.add(item.id)"
        >
        <span
          v-else
          :class="styles.avatarFallback"
          aria-hidden="true"
        >{{ initials(item.display_name || item.username) }}</span>
        <span :class="styles.names">
          <span :class="styles.displayName">{{ item.display_name || item.username }}</span>
          <span :class="styles.username">@{{ item.username }}</span>
        </span>
      </li>
      <!-- role=presentation: a listbox may only own options, and this is a
           message. The live region in NlddMarkdownEditor announces it. -->
      <li
        v-if="!items.length"
        :class="styles.empty"
        role="presentation"
      >
        {{ hasQuery ? 'Geen personen in dit kanaal gevonden' : 'Begin met typen om iemand te vinden in dit kanaal' }}
      </li>
    </ul>
  </div>
</template>
