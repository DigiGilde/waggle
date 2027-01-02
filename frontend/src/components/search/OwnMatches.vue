<!--
  Notes, concepts and posts that are not sent, matched in the browser against
  the lists the app already loads: the matching itself sends nothing.
-->
<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import { useRouter, type RouteLocationRaw } from 'vue-router';

import { useNotedCards } from '../../api/hooks';
import type { AccountTarget } from '../../api/mmCompose';
import { useDrafts, useScheduledPosts } from '../../api/outgoingPosts';
import { useMoreRows } from '../../composables/useMoreRows';
import { usePausedStatus } from '../../composables/usePausedStatus';
import { OVERVIEW_ICON } from '../../lib/cardIcons';
import { discardKeyFor } from '../../lib/delayedDiscard';
import { messageRoute } from '../../lib/messageRoute';
import { outboxPostRoute } from '../../lib/outboxRoute';
import { outgoingStateLabel } from '../../lib/outgoingState';
import { parseOwnQuery, searchOwnContent, type OwnMatch } from '../../lib/ownContentSearch';
import { isDraftDiscarding, isDraftPending } from '../../lib/pendingDrafts';
import { isPlainClick } from '../../lib/plainClick';
import type { Card } from '../../types/api';

const PREVIEW = 10;
const STEP = 20;

const ICON = { note: OVERVIEW_ICON.notes, draft: OVERVIEW_ICON.drafts, post: OVERVIEW_ICON.outbox };

const props = defineProps<{
  query: string;
  /** The channels and conversations the page knows, for the name a note's message is in. */
  targets: AccountTarget[];
}>();
const emit = defineEmits<{
  /** The row that had focus is gone, and there is no other row to take it. */
  focusLost: [];
}>();

const router = useRouter();
const notes = useNotedCards();
const drafts = useDrafts();
const posts = useScheduledPosts('all');

const list = useTemplateRef<HTMLElement>('list');
const more = useTemplateRef<HTMLElement>('more');
const limit = ref(PREVIEW);

const matches = computed(() =>
  searchOwnContent(props.query, {
    notes: notes.data.value?.items ?? [],
    // On its way out or being thrown away: Concepten does not show it either.
    drafts: (drafts.data.value?.items ?? []).filter(
      (d) => !isDraftPending(d.id) && !isDraftDiscarding(discardKeyFor(d)),
    ),
    posts: posts.data.value?.items ?? [],
  }),
);
const { shown, showMore } = useMoreRows(matches, limit, list, STEP);

// A refresh that failed leaves the list it had, and that one is searched.
const incomplete = computed(
  () =>
    parseOwnQuery(props.query) !== null &&
    [notes, drafts, posts].some((l) => l.isError.value && !l.data.value),
);

const statusText = computed(() => {
  const count = matches.value.length;
  if (count === 0) return '';
  return count === 1 ? '1 treffer in Waggle' : `${count} treffers in Waggle`;
});
const spokenStatus = usePausedStatus(statusText, () => props.query);

watch(
  () => props.query,
  () => {
    limit.value = PREVIEW;
  },
);

function matchKey(m: OwnMatch): string {
  return `${m.kind}-${m.item.id}`;
}

// A Mattermost channel id is only unique within its own server.
const targetByChannel = computed(
  () => new Map(props.targets.map((t) => [`${t.accountId}-${t.channel_id}`, t])),
);

// Mattermost names a conversation after its members' ids, or a hash of them.
const CONVERSATION_SLUG = /^(?:[a-z0-9]{26}__[a-z0-9]{26}|[0-9a-f]{40})$/;
// What the backend calls a conversation it has no name for.
const UNNAMED_CONVERSATION = new Set(['Direct bericht', 'Groepsgesprek']);

/** Where the message of a noted card stands, or null when no readable name is known. */
function noteSource(card: Card): string | null {
  const target = targetByChannel.value.get(`${card.account_id}-${card.source_data.channel_id}`);
  if (target) {
    if (target.kind === 'channel') return target.display_name;
    return UNNAMED_CONVERSATION.has(target.display_name) ? null : `het gesprek met ${target.display_name}`;
  }
  // A card stores the name from the channel's link, not the one shown.
  const slug = card.source_data.channel_name.trim();
  return slug && !CONVERSATION_SLUG.test(slug) ? slug : null;
}

function kindLine(m: OwnMatch): string {
  if (m.kind === 'note') {
    const source = noteSource(m.item);
    return source ? `Notitie bij een bericht uit ${source}` : 'Notitie';
  }
  const kind = m.kind === 'draft' ? 'Concept' : outgoingStateLabel(m.item);
  const name =
    m.item.channel_display_name?.trim() || (m.kind === 'draft' && m.item.dm_display_name?.trim());
  return name ? `${kind} voor ${name}` : kind;
}

/** The message of a note, the concept itself, or the list with the post. */
function rowRoute(m: OwnMatch): RouteLocationRaw {
  if (m.kind === 'note') return messageRoute('search', m.item.id);
  if (m.kind === 'draft') return { name: 'drafts', query: { bericht: m.item.id } };
  return outboxPostRoute(m.item);
}

function onRowClick(e: MouseEvent, m: OwnMatch) {
  if (!isPlainClick(e)) return;
  e.preventDefault();
  void router.push(rowRoute(m));
}

function rowElements(): HTMLElement[] {
  return [...(list.value?.querySelectorAll<HTMLElement>(':scope > nldd-list-item') ?? [])];
}

/** False when there is no row to focus. */
function focusFirst(): boolean {
  const [first] = rowElements();
  first?.focus();
  return !!first;
}

function focusLast(): boolean {
  const last = rowElements().at(-1);
  last?.focus();
  return !!last;
}

function focusRow(key: string | undefined): void {
  const row = rowElements().find((el) => el.dataset.rowId === key);
  if (row) row.focus();
  else if (!focusFirst()) emit('focusLost');
}

// A row that moves or goes takes focus with it, and so does "Toon meer": a note
// saves as its message is left, and the posts are refreshed every so often.
watch(matches, async () => {
  const active = document.activeElement;
  const row = rowElements().find((el) => el.contains(active));
  if (!row && !more.value?.contains(active)) return;
  await nextTick();
  if (document.activeElement !== document.body) return;
  if (row) focusRow(row.dataset.rowId);
  else if (!focusLast()) emit('focusLost');
});

defineExpose({ focusFirst });
</script>

<template>
  <!-- Stays mounted: a live region only speaks when its text changes. -->
  <p
    class="visually-hidden"
    role="status"
    data-testid="own-matches-status"
  >
    {{ spokenStatus }}
  </p>
  <nldd-container
    v-if="matches.length > 0"
    gap="12"
    data-testid="own-matches"
  >
    <nldd-title size="display-5">
      <h2>In Waggle</h2>
    </nldd-title>
    <nldd-list
      ref="list"
      accessible-label="In Waggle"
    >
      <nldd-list-item
        v-for="m in shown"
        :key="matchKey(m)"
        :data-row-id="matchKey(m)"
        :href="router.resolve(rowRoute(m)).href"
        @click="onRowClick($event, m)"
      >
        <nldd-icon-cell
          size="20"
          :icon="ICON[m.kind]"
        />
        <nldd-spacer-cell size="12" />
        <nldd-text-cell
          min-width="0"
          :supporting-text="kindLine(m)"
        >
          <!-- In `text`, NLDD draws "**" as bold. -->
          <p>{{ m.excerpt }}</p>
        </nldd-text-cell>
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
        ref="more"
        appearance="secondary"
        text="Toon meer"
        accessible-label="Toon meer uit Waggle"
        @click="showMore"
      />
    </nldd-container>
  </nldd-container>
  <nldd-text
    v-if="incomplete"
    role="alert"
    data-testid="own-matches-incomplete"
  >
    <p>Niet alles in Waggle is doorzocht. Laad de pagina opnieuw.</p>
  </nldd-text>
</template>
