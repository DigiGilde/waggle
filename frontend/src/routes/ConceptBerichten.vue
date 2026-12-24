<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { useAccounts, useCards, useReadingList, useSettings } from '../api/hooks';
import { useCardsContent } from '../api/cardContent';
import {
  useDeleteDraft,
  useDeleteNewMessageDraft,
  useDeletePostvakReplyDraft,
  useDrafts,
} from '../api/outgoingPosts';
import CardShell from '../components/cards/CardShell.vue';
import MmMessagePreview from '../components/cards/MmMessagePreview.vue';
import MmSourceBreadcrumb from '../components/cards/MmSourceBreadcrumb.vue';
import DiscardButton from '../components/composer/DiscardButton.vue';
import OverzichtShell from '../components/overzicht/OverzichtShell.vue';
import OwnContentBlock from '../components/overzicht/OwnContentBlock.vue';
import PageShell from '../components/PageShell.vue';
import { notificationBus } from '../components/notifications';
import TopNav from '../components/topnav/TopNav.vue';
import { serverCrumbFor, type ServerCrumb } from '../composables/useAccountBadge';
import { useSelectedCard } from '../composables/useSelectedCard';
import { OVERVIEW_ICON } from '../lib/cardIcons';
import { discardKeyFor, scheduleDelayedDiscard } from '../lib/delayedDiscard';
import { channelTargetFromPost } from '../lib/channelLabel';
import { mmSchemeFor } from '../lib/mmLinks';
import { isDraftDiscarding, isDraftPending } from '../lib/pendingDrafts';
import { formatRelative } from '../lib/timeFormat';
import { useComposer } from '../stores/composer';
import type { Card, CardContent, Draft, MattermostSourceData } from '../types/api';

// See NogTeDoen.vue: modal is async-loaded so CodeMirror stays out of the
// eagerly-loaded shared chunk.
const CardDetailsModal = defineAsyncComponent(
  () => import('../components/cards/CardDetailsModal.vue'),
);
const PostvakReplyDialog = defineAsyncComponent(
  () => import('../components/postvak/PostvakReplyDialog.vue'),
);

const drafts = useDrafts();
// Card lookup for the reply context (channel breadcrumb, author, original
// message) - the same shared queries the outbox page uses. A card outside
// both lists degrades to a context-less row.
const cards = useCards();
const readingList = useReadingList();
const settings = useSettings();
const accounts = useAccounts();
const composer = useComposer();
const deleteCardDraft = useDeleteDraft();
const deleteNewMessageDraft = useDeleteNewMessageDraft();
const deletePostvakReplyDraft = useDeletePostvakReplyDraft();

const cardsById = computed(() => {
  const m = new Map<string, Card>();
  for (const c of cards.data.value?.items ?? []) m.set(c.id, c);
  for (const c of readingList.data.value?.items ?? []) m.set(c.id, c);
  return m;
});

const scheme = computed(() => mmSchemeFor(settings.data.value?.open_links_in_desktop_app ?? false));

// Only the cards these concepts reply to; a new-message concept has none.
const cardContent = useCardsContent(computed(() => [
  ...new Set(
    (drafts.data.value?.items ?? [])
      .map((d) => d.card_id)
      .filter((id): id is string => !!id && cardsById.value.has(id)),
  ),
]));

type PostvakReplyDraft = Draft & {
  account_id: string;
  channel_id: string;
  root_id: string;
};

/** A reply typed in the Postvak: no card, but a thread it answers. */
function asPostvakReply(d: Draft): PostvakReplyDraft | null {
  return d.card_id === null && d.root_id && d.account_id && d.channel_id
    ? (d as PostvakReplyDraft)
    : null;
}

interface DraftRow {
  draft: Draft;
  key: string;
  isNewMessage: boolean;
  postvakReply: PostvakReplyDraft | null;
  targetLabel: string;
  sd: MattermostSourceData | null;
  content: CardContent | null;
  contentMissing: boolean;
  server: ServerCrumb | null;
  author: string | null;
  original: string | null;
  accountId: string | null;
}

// Where a new-message draft is headed, for the row's context line.
function targetLabelFor(d: Draft): string {
  if (d.channel_display_name) {
    return d.team_display_name
      ? `Naar ${d.channel_display_name} in ${d.team_display_name}`
      : `Naar ${d.channel_display_name}`;
  }
  if (d.dm_display_name) return `Naar ${d.dm_display_name}`;
  return 'Nog geen ontvanger gekozen';
}

function replyLabelFor(d: Draft): string {
  const where = channelTargetFromPost({
    channel_type: d.channel_type,
    channel_display_name: d.channel_display_name,
    team_display_name: d.team_display_name,
  });
  if (!where.name) return 'Antwoord in Postvak';
  return where.kind === 'channel' ? `Antwoord in ${where.name}` : `Antwoord aan ${where.name}`;
}

const rows = computed<DraftRow[]>(() =>
  (drafts.data.value?.items ?? [])
    // A concept locked by an in-progress send is being delivered; hide it until
    // the send settles (success removes it, undo or failure brings it back).
    // One inside its discard-undo window disappears the same way.
    .filter((draft) => !isDraftPending(draft.id) && !isDraftDiscarding(discardKeyFor(draft)))
    .map((draft) => {
    const postvakReply = asPostvakReply(draft);
    const isNewMessage = draft.card_id === null && !postvakReply;
    const card = draft.card_id ? cardsById.value.get(draft.card_id) ?? null : null;
    const sd = card?.source === 'mattermost' ? card.source_data : null;
    const content = card ? cardContent.value.content(card.id) ?? null : null;
    return {
      draft,
      key: draft.id,
      isNewMessage,
      postvakReply,
      targetLabel: isNewMessage
        ? targetLabelFor(draft)
        : postvakReply
          ? replyLabelFor(draft)
          : '',
      sd,
      content,
      contentMissing: card ? cardContent.value.isMissing(card.id) : false,
      server: card ? serverCrumbFor(accounts.data.value?.accounts ?? [], card) : null,
      // For DMs the breadcrumb already reads "@username"; an author chip
      // would repeat it.
      author:
        content && content.channel_type !== 'D'
          ? content.author_display_name || content.author_username || null
          : null,
      original: content?.message || null,
      accountId: card?.account_id ?? null,
    };
  }),
);

const { selected, open: openCard, close: closeCard } = useSelectedCard(() => [
  ...(cards.data.value?.items ?? []),
  ...(readingList.data.value?.items ?? []),
]);

const openReply = ref<PostvakReplyDraft | null>(null);

// A reply draft opens its card, a Postvak reply its thread; the new-message
// draft re-opens the composer, which re-seeds itself from the server draft.
function openRow(r: DraftRow): void {
  if (r.postvakReply) openReply.value = r.postvakReply;
  else if (r.isNewMessage) composer.open(r.draft.id);
  else if (r.draft.card_id) openCard(r.draft.card_id);
}

// A link from outside Waggle opens its concept straight away. `bericht` leaves
// the URL once handled, so a reload or Back does not open it again.
const route = useRoute();
const router = useRouter();
watch(
  () => ({
    id: route.query.bericht,
    // A cached list may predate the concept: wait for the fetch to settle.
    ready: drafts.isSuccess.value && !drafts.isFetching.value,
  }),
  ({ id, ready }) => {
    if (typeof id !== 'string' || !ready) return;
    void router.replace({ query: { ...route.query, bericht: undefined } });
    const row = rows.value.find((r) => r.draft.id === id);
    if (row) openRow(row);
    else {
      notificationBus.add({
        message: 'Dit concept bestaat niet meer. Misschien is het al verstuurd of weggegooid.',
        variant: 'warning',
      });
    }
  },
  { immediate: true },
);

function onKey(e: KeyboardEvent, r: DraftRow): void {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  openRow(r);
}

function discardRow(r: DraftRow): void {
  // A concept open in the composer would be rebuilt by autosave; close it first.
  if (r.isNewMessage && composer.draftId.value === r.draft.id) composer.close();
  scheduleDelayedDiscard({
    key: discardKeyFor(r.draft),
    fire: () =>
      r.draft.card_id
        ? deleteCardDraft.mutateAsync(r.draft.card_id)
        : r.postvakReply
          ? deletePostvakReplyDraft.mutateAsync(r.draft.id)
          : deleteNewMessageDraft.mutateAsync(r.draft.id),
    onError: () => {
      notificationBus.add({
        message: 'Weggooien mislukt. Probeer het opnieuw.',
        variant: 'critical',
      });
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
      title="Concepten"
      cards-open-on-enter
      :loading="drafts.isLoading.value"
      :error="drafts.isError.value"
      :empty="rows.length === 0"
      :empty-icon="OVERVIEW_ICON.drafts"
      empty-text="Je hebt geen openstaande concepten."
    >
      <!-- role="article", not "button": a button role flattens descendants
           for assistive tech and the Antwoord heading would disappear.
           Same clickable-article pattern as the Notities rows. -->
      <CardShell
        v-for="r in rows"
        :key="r.key"
        role="article"
        :aria-label="r.isNewMessage ? 'Concept: nieuw bericht' : r.postvakReply ? `Concept: ${r.targetLabel}` : r.author ? `Concept voor bericht van ${r.author}` : 'Concept'"
        tabindex="0"
        @click="openRow(r)"
        @keydown="onKey($event, r)"
      >
        <div
          v-if="r.isNewMessage || r.postvakReply"
          :class="$style.context"
        >
          <span :class="$style.crumb">{{ r.targetLabel }}</span>
        </div>
        <div
          v-else-if="r.sd"
          :class="$style.context"
        >
          <span :class="$style.crumb">
            <MmSourceBreadcrumb
              :sd="r.sd"
              :content="r.content"
              :content-settled="r.contentMissing"
              :scheme="scheme"
              :server="r.server?.label"
              :server-url="r.server?.url"
            />
          </span>
          <span
            v-if="r.author"
            :class="$style.author"
          >{{ r.author }}</span>
        </div>
        <MmMessagePreview
          v-if="r.original"
          :class="$style.original"
          :message="r.original"
          :account-id="r.accountId"
          :channel-id="r.sd?.channel_id"
        />
        <OwnContentBlock :label="r.isNewMessage ? 'Bericht' : 'Antwoord'">
          <p
            v-if="r.draft.content.trim()"
            :class="$style.content"
          >
            {{ r.draft.content }}
          </p>
          <p
            v-else
            :class="[$style.content, $style.emptyContent]"
          >
            Leeg concept
          </p>
        </OwnContentBlock>
        <div :class="$style.meta">
          <span>Laatst bewerkt {{ formatRelative(r.draft.updated_at) }}</span>
          <nldd-tag
            v-if="r.draft.files.length"
            color="neutral"
            size="sm"
            :text="`${r.draft.files.length} bijlage${r.draft.files.length > 1 ? 'n' : ''}`"
          />
          <span :class="$style.metaSpacer" />
          <!-- The whole row opens the concept on click AND on Enter, so both
               have to stop here: Enter would otherwise discard and open at once. -->
          <DiscardButton
            :label="`Concept weggooien: ${r.isNewMessage || r.postvakReply ? r.targetLabel : 'antwoord'}`"
            @discard="discardRow(r)"
            @click.stop
            @keydown.stop
          />
        </div>
      </CardShell>
    </OverzichtShell>
    <CardDetailsModal
      v-if="selected"
      :card="selected"
      :on-close="closeCard"
    />
    <PostvakReplyDialog
      v-if="openReply"
      :draft="openReply"
      :on-close="() => (openReply = null)"
    />
  </PageShell>
</template>

<style module>
.context {
  display: flex;
  align-items: baseline;
  gap: var(--primitives-space-8);
  min-width: 0;
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
}

.crumb {
  /* see CardRow .sourceLabel: clip+margin (not hidden) keeps the
     breadcrumb-link focus ring visible */
  overflow: clip;
  overflow-clip-margin: 4px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.author {
  white-space: nowrap;
}

.author::before {
  content: '·';
  margin-right: var(--primitives-space-8);
  color: var(--semantics-content-secondary-color);
}

/* Original message the draft replies to: same presentation as QueuedRow on
   the outbox page - italic, secondary, clamped to 2 lines. */
.original {
  line-height: 1.4;
  color: var(--semantics-content-secondary-color);
  font-style: italic;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* renderSafeMarkdown wraps text in <p>; flatten margins so the line-clamp
   clip is consistent. Lists must inline too, or the items stay
   display:list-item inside the -webkit-box clamp and stack on top of each
   other. */
.original :global(p) {
  margin: 0;
  display: inline;
}
.original :global(p + p)::before {
  content: ' ';
}
.original :global(a) {
  color: var(--semantics-links-color);
  text-decoration: underline;
}
.original :global(code) {
  font-family: var(--font-mono);
  font-size: 0.95em;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 0 4px;
  border-radius: var(--primitives-corner-radius-xs);
}
.original :global(pre),
.original :global(blockquote),
.original :global(ul),
.original :global(ol) {
  margin: 0;
  display: inline;
}
.original :global(li) {
  display: inline;
}
.original :global(li + li)::before {
  content: ' · ';
}
.original :global(img) {
  display: none;
}

.content {
  margin: 0;
  white-space: pre-line;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.emptyContent {
  font-style: italic;
  color: var(--semantics-content-secondary-color);
}

.meta {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
}

.metaSpacer {
  flex: 1;
}
</style>
