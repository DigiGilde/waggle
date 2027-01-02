<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { useCards, useReadingList } from '../api/hooks';
import { useCardsContent } from '../api/cardContent';
import { useCancelScheduled, useOutbox, useSendNow } from '../api/outgoingPosts';
import CardPage from '../components/cards/CardPage.vue';
import type { CategoryRow } from '../components/cards/CategoriesPanel.vue';
import CategoryPanes from '../components/cards/CategoryPanes.vue';
import OverzichtShell from '../components/overzicht/OverzichtShell.vue';
import QueuedRow from '../components/scheduling/QueuedRow.vue';
import { useOpenedAt } from '../composables/useOpenedAt';
import { useOpenStoppedPost } from '../composables/useOpenStoppedPost';
import { useDismissStoppedPost } from '../composables/useDismissStoppedPost';
import { useResendPost } from '../composables/useResendPost';
import { OUTBOX_SECTION_ICON } from '../lib/cardIcons';
import { messageRoute, openMessageId } from '../lib/messageRoute';
import { outboxCategory, outboxRoute, type OutboxCategory } from '../lib/outboxRoute';
import type { Card, ScheduledPost } from '../types/api';

// Async: it carries the editor.
const ScheduledPostEditDialog = defineAsyncComponent(
  () => import('../components/scheduling/ScheduledPostEditDialog.vue'),
);

const outbox = useOutbox();
// Card lookup for QueuedRow's thread context (channel/author/original
// message); a card outside both lists degrades to a context-less row.
const cards = useCards();
const readingList = useReadingList();

const cancel = useCancelScheduled();
const sendNow = useSendNow();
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

const CATEGORIES: { key: OutboxCategory; label: string; emptyText: string }[] = [
  { key: 'mislukt', label: 'Mislukt', emptyText: 'Niks mislukt.' },
  { key: 'wacht', label: 'Wacht op verzending', emptyText: 'Niks wacht op verzending.' },
  { key: 'verzonden', label: 'Verzonden', emptyText: 'Nog niks verzonden.' },
];

// History reads newest-first; the waiting list keeps the API's
// soonest-first order.
function newestFirst(a: ScheduledPost, b: ScheduledPost): number {
  return (b.scheduled_at ?? b.updated_at).localeCompare(a.scheduled_at ?? a.updated_at);
}

const posts = computed<Record<OutboxCategory, ScheduledPost[]>>(() => {
  const inCategory = (key: OutboxCategory) =>
    (outbox.data.value?.items ?? []).filter((p) => outboxCategory(p) === key);
  return {
    mislukt: inCategory('mislukt').sort(newestFirst),
    wacht: inCategory('wacht'),
    verzonden: inCategory('verzonden').sort(newestFirst),
  };
});

const route = useRoute();
const router = useRouter();
const category = computed(() => CATEGORIES.find((c) => c.key === route.params.category) ?? CATEGORIES[1]!);
const openId = computed(() => openMessageId(route));
/** The post the page was opened at. */
const openedAtId = computed(() => route.query.bericht);
const openedAt = useOpenedAt();

const categories = computed<CategoryRow[]>(() => CATEGORIES.map((c) => ({
  key: c.key,
  text: c.label,
  icon: OUTBOX_SECTION_ICON[c.key],
  count: outbox.data.value && posts.value[c.key].length,
  to: outboxRoute(c.key),
  current: c === category.value,
})));

function openCard(id: string): void {
  void router.push(messageRoute('outbox', id, category.value.key));
}

// Taking a stopped message back takes a moment, in which the reader can go elsewhere.
let openedFrom = '';
const { open: takeBack, isOpening } = useOpenStoppedPost((id) => {
  if (route.fullPath === openedFrom) openCard(id);
});
function openStopped(post: ScheduledPost): void {
  openedFrom = route.fullPath;
  void takeBack(post);
}

const editing = ref<ScheduledPost | null>(null);
// The categories share this page, so the dialog does not go by itself.
watch(() => route.fullPath, () => { editing.value = null; });
</script>

<template>
  <CategoryPanes
    title="Uitgaande post"
    :categories="categories"
    :is-message="openId !== undefined"
  >
    <OverzichtShell
      :loading="outbox.isLoading.value"
      :error="outbox.isError.value"
      :empty="posts[category.key].length === 0"
      :empty-icon="OUTBOX_SECTION_ICON[category.key]"
      :empty-text="category.emptyText"
    >
      <!-- Not on the card: a tabindex there keeps Tab from the buttons in it. -->
      <div
        v-for="post in posts[category.key]"
        :key="post.id"
        :ref="post.id === openedAtId ? openedAt : undefined"
        :tabindex="post.id === openedAtId ? -1 : undefined"
        :aria-current="post.id === openedAtId ? 'true' : undefined"
      >
        <QueuedRow
          :post="post"
          :card="post.card_id ? cardsById.get(post.card_id) ?? null : null"
          :card-content="post.card_id ? cardContent.content(post.card_id) : null"
          :state-tag="post.state === 'cancelled'"
          :opening="isOpening(post.id)"
          :highlighted="post.id === openedAtId"
          @cancel="cancel.mutate(post.id)"
          @send-now="sendNow.mutate(post.id)"
          @edit="editing = post"
          @open-card="post.card_id && openCard(post.card_id)"
          @open="openStopped(post)"
          @resend="resend(post)"
          @dismiss="dismiss(post)"
        />
      </div>
    </OverzichtShell>
    <ScheduledPostEditDialog
      v-if="editing"
      :post="editing"
      :on-close="() => (editing = null)"
    />
    <template #message="place">
      <CardPage
        v-bind="place"
        :key="openId"
        :card-id="openId!"
      />
    </template>
  </CategoryPanes>
</template>
