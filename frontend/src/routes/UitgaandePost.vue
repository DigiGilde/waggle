<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';

import { useCards, useReadingList } from '../api/hooks';
import { useCardsContent } from '../api/cardContent';
import { useCancelScheduled, useOutbox, useSaveDraft, useSendNow } from '../api/outgoingPosts';
import OverzichtShell from '../components/overzicht/OverzichtShell.vue';
import PageShell from '../components/PageShell.vue';
import QueuedRow from '../components/scheduling/QueuedRow.vue';
import TopNav from '../components/topnav/TopNav.vue';
import { useOpenStoppedPost } from '../composables/useOpenStoppedPost';
import { useDismissStoppedPost } from '../composables/useDismissStoppedPost';
import { useResendPost } from '../composables/useResendPost';
import { useSelectedCard } from '../composables/useSelectedCard';
import { OUTBOX_SECTION_ICON, OVERVIEW_ICON } from '../lib/cardIcons';
import { useSectionCollapseState } from '../stores/sectionCollapseState';
import type { Card, ScheduledPost } from '../types/api';

// See NogTeDoen.vue: modal is async-loaded so CodeMirror stays out of the
// eagerly-loaded shared chunk.
const CardDetailsModal = defineAsyncComponent(
  () => import('../components/cards/CardDetailsModal.vue'),
);

const outbox = useOutbox();
// Card lookup for QueuedRow's thread context (channel/author/original
// message); a card outside both lists degrades to a context-less row.
const cards = useCards();
const readingList = useReadingList();

const cancel = useCancelScheduled();
const sendNow = useSendNow();
const saveDraft = useSaveDraft();
const { resend } = useResendPost();
const { dismiss } = useDismissStoppedPost();

const cardsById = computed(() => {
  const m = new Map<string, Card>();
  for (const c of cards.data.value?.items ?? []) m.set(c.id, c);
  for (const c of readingList.data.value?.items ?? []) m.set(c.id, c);
  return m;
});

// Only the cards these rows actually show context for - an outbox of 200 rows
// on 3 cards is 3 ids, not 200.
const cardContent = useCardsContent(computed(() => [
  ...new Set(
    (outbox.data.value?.items ?? [])
      .map((p) => p.card_id)
      .filter((id): id is string => !!id && cardsById.value.has(id)),
  ),
]));

interface OutboxSection {
  key: string;
  collapseKey: string;
  label: string;
  icon: string;
  posts: ScheduledPost[];
}

// History reads newest-first; the waiting list keeps the API's
// soonest-first order.
function newestFirst(a: ScheduledPost, b: ScheduledPost): number {
  return (b.scheduled_at ?? b.updated_at).localeCompare(a.scheduled_at ?? a.updated_at);
}

const sections = computed<OutboxSection[]>(() => {
  const failed: ScheduledPost[] = [];
  const waiting: ScheduledPost[] = [];
  const done: ScheduledPost[] = [];
  for (const p of outbox.data.value?.items ?? []) {
    if (p.state === 'scheduled' || p.state === 'sending') {
      waiting.push(p);
    } else if (
      p.state === 'failed' ||
      (p.state === 'cancelled' && p.cancellation_reason !== 'cancelled_by_user')
    ) {
      // Same rule as selectProblemPosts: a system-cancelled send (thread
      // changed, token expired) needs attention like a failure; a user
      // cancel is history.
      failed.push(p);
    } else {
      done.push(p);
    }
  }
  failed.sort(newestFirst);
  done.sort(newestFirst);
  return [
    {
      key: 'mislukt',
      collapseKey: 'uitgaande-post-mislukt',
      label: 'Mislukt',
      icon: OUTBOX_SECTION_ICON.mislukt,
      posts: failed,
    },
    {
      key: 'wacht',
      collapseKey: 'uitgaande-post-wacht',
      label: 'Wacht op verzending',
      icon: OUTBOX_SECTION_ICON.wacht,
      posts: waiting,
    },
    {
      key: 'verzonden',
      collapseKey: 'uitgaande-post-verzonden',
      label: 'Verzonden',
      icon: OUTBOX_SECTION_ICON.verzonden,
      posts: done,
    },
  ].filter((s) => s.posts.length > 0);
});

const sectionState = useSectionCollapseState({
  'uitgaande-post-mislukt': true,
  'uitgaande-post-wacht': true,
  'uitgaande-post-verzonden': true,
});

const empty = computed(() => (outbox.data.value?.items ?? []).length === 0);

// The loaded lists cover the common case; useSelectedCard fetches a
// card it does not hold (e.g. one already outside the completed window).
const { selected, open: openCard, close: closeCard } = useSelectedCard(() => [
  ...(cards.data.value?.items ?? []),
  ...(readingList.data.value?.items ?? []),
]);
const { open: openStopped, isOpening } = useOpenStoppedPost(openCard);

/**
 * A pending edit cancels the schedule first and stops on 410 when the runner
 * already claimed the post. Opening the card then lets useServerDraftSync pick
 * the draft up in the composer. Stopped rows go through useOpenStoppedPost.
 */
function handleEdit(post: ScheduledPost): void {
  const cardId = post.card_id;
  // A new-message new message has no card to load the draft onto; it is not
  // editable from the overview (only cancel / send-now apply). QueuedRow hides
  // the edit button for these rows.
  if (cardId === null) return;
  const openWithDraft = () => {
    saveDraft.mutate(
      { cardId, content: post.content, fileRefs: post.files.map((f) => f.ref) },
      { onSuccess: () => openCard(cardId) },
    );
  };
  cancel.mutate(post.id, {
    onSuccess: openWithDraft,
    onError: (err) => {
      const msg = (err as Error).message || '';
      if (msg.includes('410') || msg.toLowerCase().includes('sent')) {
        window.alert('Te laat. Dit bericht wordt nu verzonden, bewerken kan niet meer.');
      } else {
        window.alert(`Bewerken mislukt: ${msg || 'onbekende fout'}`);
      }
    },
  });
}
</script>

<template>
  <PageShell>
    <template #nav>
      <TopNav :show-search="false" />
    </template>
    <OverzichtShell
      title="Uitgaande post"
      :loading="outbox.isLoading.value"
      :error="outbox.isError.value"
      :empty="empty"
      :empty-icon="OVERVIEW_ICON.outbox"
      empty-text="Er staat niets in je uitgaande post."
    >
      <section
        v-for="s in sections"
        :key="s.key"
        :class="$style.section"
        role="region"
        :aria-label="s.label"
      >
        <button
          type="button"
          :class="$style.toggle"
          :aria-expanded="sectionState.open[s.collapseKey]"
          :aria-controls="`outbox-section-${s.key}`"
          @click="sectionState.toggle(s.collapseKey)"
        >
          <nldd-icon
            v-if="sectionState.open[s.collapseKey]"
            name="chevron-down-small"
            :class="$style.caret"
            size="16"
            aria-hidden="true"
          />
          <nldd-icon
            v-else
            name="chevron-right-small"
            :class="$style.caret"
            size="16"
            aria-hidden="true"
          />
          <nldd-icon
            :name="s.icon"
            size="16"
            :class="$style.sectionIcon"
            aria-hidden="true"
          />
          <span :class="$style.label">{{ s.label }}</span>
          <span class="section-count">{{ s.posts.length }}</span>
        </button>
        <ul
          v-if="sectionState.open[s.collapseKey]"
          :id="`outbox-section-${s.key}`"
          :class="$style.list"
        >
          <li
            v-for="post in s.posts"
            :key="post.id"
            :class="$style.item"
          >
            <QueuedRow
              :post="post"
              :card="post.card_id ? cardsById.get(post.card_id) ?? null : null"
              :card-content="post.card_id ? cardContent.content(post.card_id) : null"
              :state-tag="post.state === 'cancelled'"
              :opening="isOpening(post.id)"
              @cancel="cancel.mutate(post.id)"
              @send-now="sendNow.mutate(post.id)"
              @edit="handleEdit(post)"
              @open-card="post.card_id && openCard(post.card_id)"
              @open="openStopped(post)"
              @resend="resend(post)"
              @dismiss="dismiss(post)"
            />
          </li>
        </ul>
      </section>
    </OverzichtShell>
    <CardDetailsModal
      v-if="selected"
      :card="selected"
      :on-close="closeCard"
    />
  </PageShell>
</template>

<style module>
/* Separation between sections comes from the OverzichtShell rows-gap, not
   margins. */
.section {
  display: flex;
  flex-direction: column;
}

.toggle {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-8) 0;
  background: transparent;
  border: 0;
  border-radius: var(--primitives-corner-radius-sm);
  cursor: pointer;
  font-weight: var(--primitives-font-weight-body-medium);
  color: var(--semantics-content-color);
  text-align: left;
  width: 100%;
}

.toggle:hover {
  background: var(--semantics-surfaces-base-background-color);
}

.caret {
  color: var(--semantics-content-secondary-color);
  flex-shrink: 0;
}

.sectionIcon {
  flex-shrink: 0;
}

.label {
  flex: 1;
  min-width: 0;
}

.list {
  list-style: none;
  margin: 0;
  padding: var(--primitives-space-4) 0 0 0;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

.item {
  display: contents;
}
</style>
