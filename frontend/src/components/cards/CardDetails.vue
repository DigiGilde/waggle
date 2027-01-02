<!--
  What the page of a message shows below its title: the message itself, what is
  said around it, the reply field, the notes and the card actions. Loaded apart
  from that page (CardPage), because of the editor.
-->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';

import { useThread, useUpdateNotes } from '../../api/hooks';
import type { CardContentLookup } from '../../api/cardContent';
import { useCardSectionVisibility } from '../../composables/useCardSectionVisibility';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { useMessageMentions } from '../../composables/useMessageMentions';
import { useOpenedAt } from '../../composables/useOpenedAt';
import {
  registerCardActionRunner, unregisterCardActionRunner, type CardActionRunner,
} from '../../lib/cardActionBridge';
import { cardBodyPlaceholder } from '../../lib/cardBodyPlaceholder';
import { PANEL_ICON } from '../../lib/cardIcons';
import { channelTargetFromContent, channelTargetParts } from '../../lib/channelLabel';
import type { MmScheme } from '../../lib/mmLinks';
import { isNavigating } from '../../stores/navigation';
import { consumeReplyFocus } from '../../stores/replyFocus';
import type { Card, OutgoingDestination } from '../../types/api';
import AttachmentPreview, { attachmentKind } from '../attachments/AttachmentPreview.vue';
import CardContentError from './CardContentError.vue';
import NotesEditor from './NotesEditor.vue';
import ReactionBar from '../composer/ReactionBar.vue';
import { cardReactionTarget } from '../composer/reactionTarget';
import ReplyComposer from '../composer/ReplyComposer.vue';
import { cardReplyTarget } from '../composer/replyTarget';
import CardActions from './CardActions.vue';
import ChannelContextView from './ChannelContextView.vue';
import Hint from '../hints/Hint.vue';
import MessageOverlays from '../messages/MessageOverlays.vue';
import { buildOnboardingTimeline, isOnboardingCard } from '../../lib/onboardingCard';
import SafeMarkdown from '../SafeMarkdown.vue';

const props = defineProps<{
  card: Card;
  /** Live message payload for this card (see api/cardContent). */
  lookup: CardContentLookup;
  scheme: MmScheme;
  /** The cards before and after this one in the list it was opened from. */
  previous?: string;
  next?: string;
  openAtNotes?: boolean;
  /** Steps 4-7 of the todo tour live in here. Absent outside the tour. */
  tourStep?: number;
}>();

const emit = defineEmits<{ step: [id: string]; close: []; tourClose: [reason: string] }>();

// The onboarding card is no real Mattermost post: no channel to fetch, nothing it
// could send. Its controls stay visible but inert, so the tour can point at them.
const demo = computed(() => isOnboardingCard(props.card));
const demoTimeline = computed(() => (demo.value ? buildOnboardingTimeline(new Date()) : undefined));

// --- Mattermost source data ---
const sd = computed(() => props.card.source_data);
const content = computed(() => props.lookup.content(props.card.id));
const contentMissing = computed(() => props.lookup.isMissing(props.card.id));

// What the reply composer answers.
const replyTarget = computed(() =>
  cardReplyTarget({
    cardId: props.card.id,
    card: () => props.card,
    cardContent: () => content.value,
    track: props.card.track,
    accountId: props.card.account_id,
  }),
);
const bodyPlaceholder = computed(() => cardBodyPlaceholder(props.lookup));

const {
  mentions,
  popover: mentionPopover,
  bind: bindMentions,
  close: closeMentionPopover,
} = useMessageMentions({
  accountId: () => props.card.account_id,
  channelId: () => sd.value.channel_id,
  texts: () => [content.value?.message],
  permalink: () => sd.value.permalink,
  scheme: () => props.scheme,
});

// --- Panel toggles ---
// Two readings of the same messages: the channel around the post, which folds
// the thread down to what places the saved message, and the thread on its own.
const replyCount = computed(() => content.value?.reply_count ?? 0);
const isReply = computed(() => Boolean(sd.value.thread_root_id));
const hasReplies = computed(() => replyCount.value > 0);
const threadAvailable = computed(() => !demo.value && (isReply.value || hasReplies.value));
const contextAvailable = computed(() => demo.value || Boolean(sd.value.channel_id));
const threadOpen = ref(false);
const contextOpen = ref(false);
// Set by whichever panel is open, once it actually draws the saved message.
const panelShowsMessage = ref(false);

// One panel at a time: both render the saved message, so together they would
// show it twice.
function toggleThread() {
  threadOpen.value = !threadOpen.value;
  if (threadOpen.value) contextOpen.value = false;
}

function toggleContext() {
  contextOpen.value = !contextOpen.value;
  if (contextOpen.value) threadOpen.value = false;
}

const threadToggleLabel = computed(() =>
  threadOpen.value ? 'Verberg de thread' : 'Toon de thread',
);

const contextToggleLabel = computed(() =>
  contextOpen.value ? 'Verberg eerdere en latere berichten' : 'Toon eerdere en latere berichten',
);

// Fetch thread eagerly so saved-post reactions are visible without opening the thread-view.
const { data: threadData } = useThread(() => props.card.id, () => !demo.value);
const savedPostReactions = computed(
  () => threadData.value?.messages.find((m) => m.is_saved)?.reactions ?? [],
);
const currentMmUser = computed(() => threadData.value?.current_user ?? null);

// --- Attachments ---
const attachments = computed(() => content.value?.attachments ?? []);
const imageAttachments = computed(() => attachments.value.filter((a) => attachmentKind(a) === 'image'));
const lightboxImages = computed(() =>
  imageAttachments.value.map((a) => ({
    src: `/api/mm/file/${a.id}?account_id=${props.card.account_id ?? ''}`,
    alt: a.name || 'bijlage',
  })),
);
const fileAttachments = computed(() => attachments.value.filter((a) => attachmentKind(a) !== 'image'));

// --- Lightbox ---
const lightbox = useImageLightbox();

// --- Notes ---
// cardId comes from NotesEditor: a save can still be under way when the reader
// goes on to another card.
const updateNotes = useUpdateNotes();
function saveNotes(cardId: string, md: string) {
  updateNotes.mutate({ id: cardId, notes: md });
}

// --- Section visibility (notes editor) ---
// Notes default to hidden unless the card already has content. User choice is
// persisted per card in LocalStorage.
const { showNotes, toggleNotes } = useCardSectionVisibility(props.card.id, Boolean(props.card.notes?.trim()));
// Not toggleNotes: this is no choice to keep for the next time.
if (props.openAtNotes) showNotes.value = true;
const openedAt = useOpenedAt();

const replyComposerRef = ref<{ focus: () => void; destination: OutgoingDestination } | null>(
  null,
);

// The section header names where the reply is going, so it never contradicts
// the primary button ("Verzend in kanaal") once the destination is switched.
// Split into lead/name so the template can bold the name without v-html.
const replyHeaderParts = computed(() => {
  if (replyComposerRef.value?.destination !== 'channel') return null;
  return channelTargetParts(channelTargetFromContent(content.value, sd.value.channel_name));
});

// --- Keyboard shortcuts ---
// The letters act on this card while it is open, through the same seam as the
// card with focus in a list (cardActionBridge).
const cardActionsRef = ref<InstanceType<typeof CardActions> | null>(null);

/** After an action that takes the card out of its list. */
function moveOn(): void {
  if (props.next) emit('step', props.next);
  else emit('close');
}

/** Runs one that does, when there is one to run: the demo card has none. */
function runAndMoveOn(action: (() => boolean) | undefined): boolean {
  const ran = !demo.value && action?.() === true;
  if (ran) moveOn();
  return ran;
}

/** On the way to another message a key is not for this one any more. */
function whileHere<A extends unknown[]>(act: (...args: A) => boolean): (...args: A) => boolean {
  return (...args) => isNavigating.value || act(...args);
}

const runner: CardActionRunner = {
  run: whileHere((_keys, name) => {
    const actions = cardActionsRef.value;
    if (name === 'd') return !demo.value && actions?.runDoeNu() === true;
    return runAndMoveOn(name === 'v' ? actions?.runComplete : actions?.runBacklog);
  }),
  openBubblePopover: whileHere(() => !demo.value && cardActionsRef.value?.runOpenBubble(moveOn) === true),
  switchTrack: whileHere(() => runAndMoveOn(cardActionsRef.value?.runSwitchTrack)),
  openForReply: whileHere(() => {
    replyComposerRef.value?.focus();
    return replyComposerRef.value !== null;
  }),
  step: whileHere((delta) => {
    const id = delta === 1 ? props.next : props.previous;
    if (id) emit('step', id);
    return id !== undefined;
  }),
};

onMounted(() => {
  registerCardActionRunner(runner);
  // Asked for where the card was opened (CardRow's 'r'). The NLDD elements around
  // the field draw right after this, and nothing in them takes focus before that.
  if (consumeReplyFocus(props.card.id)) setTimeout(() => replyComposerRef.value?.focus());
});
onUnmounted(() => unregisterCardActionRunner(runner));
</script>

<template>
  <nldd-container
    gap="16"
    sm-gap="12"
    padding-top="16"
  >
    <!-- Until an open panel draws the message itself. One that is loading,
         empty or failed does not, and hiding it then leaves nothing to read. -->
    <template v-if="!panelShowsMessage">
      <CardContentError :content="lookup" />
      <p
        v-if="contentMissing"
        :class="$style.tombstone"
      >
        Bericht is niet meer beschikbaar in Mattermost
      </p>
      <SafeMarkdown
        v-else-if="content"
        :ref="bindMentions"
        :class="[$style.message, 'wg-prose']"
        :source="content.message"
        :mentions="mentions"
        :account-id="card.account_id"
      />
      <p
        v-else
        :class="$style.tombstone"
      >
        {{ bodyPlaceholder }}
      </p>

      <!-- Image attachments -->
      <div
        v-if="imageAttachments.length > 0"
        :class="$style.attachments"
      >
        <button
          v-for="(att, i) in imageAttachments"
          :key="att.id"
          type="button"
          :class="[$style.thumbButton, $style.attachmentLink]"
          :aria-label="`Afbeelding ${att.name || 'bijlage'} vergroten`"
          @click.prevent.stop="lightbox.openImages(lightboxImages, i)"
        >
          <img
            :src="`/api/mm/file/${att.id}?account_id=${card.account_id ?? ''}`"
            :alt="att.name || 'bijlage'"
            :class="$style.attachmentImage"
            loading="lazy"
          >
        </button>
      </div>

      <!-- Non-image file attachments: cards with in-page video/html preview -->
      <AttachmentPreview
        v-if="fileAttachments.length > 0"
        :attachments="fileAttachments"
        :account-id="card.account_id"
        :class="$style.attachments"
      />

      <div :class="$style.reactionBarWrap">
        <ReactionBar
          :target="cardReactionTarget(card.id)"
          :post-id="card.source_id"
          :reactions="savedPostReactions"
          :account-id="card.account_id"
          :current-user="currentMmUser"
        />
      </div>
    </template>

    <!-- Surrounding channel messages, with this card's thread folded in place -->
    <ChannelContextView
      v-if="contextOpen"
      :card-id="card.id"
      :account-id="card.account_id"
      :channel-id="sd.channel_id"
      :permalink="sd.permalink"
      :scheme="scheme"
      :has-thread="threadAvailable"
      :demo="demoTimeline"
      @shows-saved-message="panelShowsMessage = $event"
    />

    <!-- The thread on its own, without the channel around it -->
    <ChannelContextView
      v-if="threadOpen"
      mode="thread"
      :card-id="card.id"
      :account-id="card.account_id"
      :channel-id="sd.channel_id"
      :permalink="sd.permalink"
      :scheme="scheme"
      @shows-saved-message="panelShowsMessage = $event"
    />

    <!-- Panel toggles: a row of controls on the message above, sitting
         directly above the reply composer they lead into. -->
    <nldd-container
      v-if="contextAvailable || threadAvailable"
      layout="wrap"
      gap="8"
    >
      <Hint
        :active="tourStep === 4"
        text="Het gesprek eromheen"
        supporting-text="Wat er in het kanaal voor en na dit bericht staat, met de antwoorden erop dichtgeklapt. Vouw het hier uit."
        placement="auto"
        @close="emit('tourClose', $event)"
      >
        <nldd-button
          v-if="contextAvailable"
          :start-icon="PANEL_ICON.context"
          :text="contextToggleLabel"
          horizontal-alignment="left"
          :expanded="contextOpen || undefined"
          @click="toggleContext"
        />
      </Hint>
      <nldd-button
        v-if="threadAvailable"
        :start-icon="PANEL_ICON.thread"
        :text="threadToggleLabel"
        :expanded="threadOpen || undefined"
        @click="toggleThread"
      />
    </nldd-container>

    <!-- Reply composer (Mattermost cards only) -->
    <nldd-container
      v-if="card.source === 'mattermost'"
      gap="8"
      padding-top="8"
    >
      <nldd-title size="display-6">
        <h2>
          <template v-if="replyHeaderParts && replyHeaderParts.name">
            Nieuw bericht {{ replyHeaderParts.lead }} <strong>{{ replyHeaderParts.name }}</strong>
          </template>
          <template v-else-if="replyHeaderParts">
            Nieuw bericht {{ replyHeaderParts.lead }}
          </template>
          <template v-else>
            Antwoord in thread
          </template>
        </h2>
      </nldd-title>
      <Hint
        :active="tourStep === 5"
        text="Antwoorden"
        :supporting-text="`Je reageert hier, en het antwoord komt gewoon in Mattermost terecht. Opmaak, bijlagen en emoji kan via de balk. Markdown wordt ook ondersteund.`"
        placement="auto"
        @close="emit('tourClose', $event)"
      >
        <ReplyComposer
          ref="replyComposerRef"
          :target="replyTarget"
          :disabled="demo"
          :hint-active="tourStep === 7"
          hint-text="Nu of later versturen"
          :hint-supporting-text="`Verzend stuurt je antwoord meteen.\nVia het pijltje plan je het in voor later.`"
          @hint-close="emit('tourClose', $event)"
        />
      </Hint>
    </nldd-container>

    <!-- Notes (toggleable) -->
    <nldd-container
      v-if="showNotes"
      gap="8"
      padding-top="8"
    >
      <nldd-title size="display-6">
        <h2
          :ref="openAtNotes ? openedAt : undefined"
          :tabindex="openAtNotes ? -1 : undefined"
        >
          Mijn notities
        </h2>
      </nldd-title>
      <NotesEditor
        :card-id="card.id"
        :value="card.notes ?? ''"
        :on-save="saveNotes"
        :error="updateNotes.error.value ? (updateNotes.error.value as Error).message : null"
      />
    </nldd-container>

    <!-- inert sits inside the Hint: it applies to the flat tree, so wrapping the
         Hint would make its own callout unclickable too. -->
    <Hint
      :active="tourStep === 6"
      text="Status en acties"
      :supporting-text="`Hier bepaal je wat er met dit bericht gebeurt: nu doen, later, of er niks meer mee doen (voltooien). En je kunt er notities bij zetten of het naar je leeslijst verplaatsen.`"
      placement="auto"
      @close="emit('tourClose', $event)"
    >
      <div :inert="demo || isNavigating">
        <CardActions
          ref="cardActionsRef"
          :card="card"
          :show-notes="showNotes"
          :on-toggle-notes="toggleNotes"
          :on-completed="() => emit('close')"
        />
      </div>
    </Hint>

    <MessageOverlays
      :account-id="card.account_id"
      :mention-popover="mentionPopover"
      :lightbox="lightbox"
      @close-mention="closeMentionPopover"
    />
  </nldd-container>
</template>

<style module>
/* The reaction bar is a tail on the preceding message, not a standalone
   section. Pull it almost flush to the message body so it reads as part
   of the post, not as its own section. */
.reactionBarWrap {
  margin-top: calc(var(--primitives-space-4) - var(--primitives-space-16));
}

/* Stands in for the message: still loading, or gone from Mattermost. */
.tombstone {
  margin: 0;
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}

.message {
  /* Roomier than in a row: this is where a message is read. */
  --wg-prose-gap: var(--primitives-space-12);
  max-width: var(--reading-measure);
  line-height: var(--primitives-line-height-snug);
  word-wrap: break-word;
}

.message :global(input[type="checkbox"]) {
  margin-right: var(--primitives-space-4);
  accent-color: var(--semantics-links-color);
}
.attachments {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

.thumbButton {
  background: transparent;
  border: 0;
  padding: 0;
  cursor: zoom-in;
  display: inline-flex;
  border-radius: var(--primitives-corner-radius-xs);
}

.attachmentLink {
  display: block;
  line-height: 0;
  border-radius: var(--primitives-corner-radius-sm);
  overflow: hidden;
  border: 1px solid var(--semantics-dividers-color);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  align-self: flex-start;
}
.attachmentLink:hover {
  border-color: var(--semantics-links-color);
}

.attachmentImage {
  display: block;
  max-width: 100%;
  max-height: 400px;
  width: auto;
  height: auto;
  object-fit: contain;
}
</style>
