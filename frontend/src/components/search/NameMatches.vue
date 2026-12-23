<!--
  Channels and conversations whose name matches what is in the search field,
  matched in the browser against the list the app already holds: typing here
  sends nothing to Mattermost.
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue';
import { useRouter } from 'vue-router';

import type { AccountTarget } from '../../api/mmCompose';
import { rowKey } from '../../api/unread';
import { useMoreRows } from '../../composables/useMoreRows';
import { channelKindIcon } from '../../lib/cardIcons';
import { channelMeta } from '../../lib/channelLabel';
import { channelRoute } from '../../lib/channelRows';
import { isPlainClick } from '../../lib/plainClick';
import { matchesTokens, queryTokens, rankTargets } from '../../lib/targetRanking';

const PREVIEW = 10;
const STEP = 20;
const MIN_CHARACTERS = 2;
/** Spoken on every key, the count would talk over the typing. */
const STATUS_PAUSE_MS = 600;

const props = defineProps<{
  query: string;
  items: AccountTarget[];
  /** More than one server is connected, so a row names its own. */
  showServer: boolean;
}>();

const router = useRouter();
const list = useTemplateRef<HTMLElement>('list');
const limit = ref(PREVIEW);

// The field also takes Mattermost's search syntax, which no name contains.
// A row shows a username as "@name", and the name itself has no "@".
function nameTokens(query: string): string[] {
  return queryTokens(query.replace(/"/g, ' '))
    .filter((token) => !token.startsWith('-'))
    .map((token) => token.replace(/^@/, '').replace(/\*+$/, ''))
    .filter(Boolean);
}

const matches = computed(() => {
  const tokens = nameTokens(props.query);
  if ([...tokens.join('')].length < MIN_CHARACTERS) return [];
  const found = props.items.filter((t) => matchesTokens(t, tokens));
  // rankTargets only reorders, so the account fields are still there.
  return rankTargets(found, tokens) as AccountTarget[];
});
const { shown, showMore } = useMoreRows(matches, limit, list, STEP);

const statusText = computed(() => {
  const count = matches.value.length;
  if (count === 0) return '';
  return count === 1 ? '1 kanaal of gesprek' : `${count} kanalen en gesprekken`;
});
const spokenStatus = ref(statusText.value);
let statusTimer: number | undefined;

watch([() => props.query, statusText], ([, text]) => {
  window.clearTimeout(statusTimer);
  if (!text) spokenStatus.value = '';
  else statusTimer = window.setTimeout(() => (spokenStatus.value = text), STATUS_PAUSE_MS);
});
onBeforeUnmount(() => window.clearTimeout(statusTimer));

watch(
  () => props.query,
  () => {
    limit.value = PREVIEW;
  },
);

function onRowClick(e: MouseEvent, t: AccountTarget) {
  if (!isPlainClick(e)) return;
  e.preventDefault();
  void router.push(channelRoute(t));
}

/** False when there is no row to focus. */
function focusFirst(): boolean {
  const first = list.value?.querySelector<HTMLElement>(':scope > nldd-list-item');
  first?.focus();
  return !!first;
}

defineExpose({ focusFirst });
</script>

<template>
  <!-- Stays mounted: a live region only speaks when its text changes. -->
  <p
    class="visually-hidden"
    role="status"
    data-testid="name-matches-status"
  >
    {{ spokenStatus }}
  </p>
  <nldd-container
    v-if="matches.length > 0"
    gap="12"
    data-testid="name-matches"
  >
    <nldd-title size="display-5">
      <h2>Kanalen en gesprekken</h2>
    </nldd-title>
    <nldd-list
      ref="list"
      accessible-label="Kanalen en gesprekken"
    >
      <nldd-list-item
        v-for="t in shown"
        :key="rowKey(t)"
        :href="router.resolve(channelRoute(t)).href"
        @click="onRowClick($event, t)"
      >
        <nldd-icon-cell
          size="20"
          :icon="channelKindIcon(t.channel_type)"
        />
        <nldd-spacer-cell size="12" />
        <nldd-text-cell
          min-width="0"
          :text="t.display_name"
          :supporting-text="channelMeta(t, showServer ? t.accountLabel : null)"
        />
        <nldd-icon-cell
          size="20"
          color="secondary"
          icon="chevron-right"
        />
      </nldd-list-item>
    </nldd-list>
    <nldd-container
      v-if="matches.length > shown.length"
      horizontal-alignment="center"
    >
      <nldd-button
        appearance="secondary"
        text="Toon meer"
        accessible-label="Toon meer kanalen en gesprekken"
        @click="showMore"
      />
    </nldd-container>
  </nldd-container>
</template>
