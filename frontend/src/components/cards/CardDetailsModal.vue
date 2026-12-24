<!--
  Card detail modal. Opens over the focus or reading-list view with full MM post content,
  channel-context and thread toggles, attachment viewer, notes editor and card actions.
-->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';

import { useSettings, useThread, useUpdateNotes } from '../../api/hooks';
import { useCardsContent } from '../../api/cardContent';
import { useAccountBadge } from '../../composables/useAccountBadge';
import { useCardSectionVisibility } from '../../composables/useCardSectionVisibility';
import { getAdjacentCardInGroup } from '../../composables/useCardKeyboardNav';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { useMessageMentions } from '../../composables/useMessageMentions';
import { announce } from '../../composables/useSortable';
import { cardBodyPlaceholder } from '../../lib/cardBodyPlaceholder';
import { ACTION_ICON, PANEL_ICON } from '../../lib/cardIcons';
import { channelTargetFromContent, channelTargetParts } from '../../lib/channelLabel';
import { isEditableTarget } from '../../lib/editableTarget';
import { mmAvatarUrl, mmSchemeFor, toMmUrl } from '../../lib/mmLinks';
import { shortcutKey, shortcutsEnabled } from '../../lib/shortcuts';
import { undoLatest } from '../../lib/statusNotification';
import { copyMmLink } from '../../stores/copyLink';
import { consumeReplyFocus } from '../../stores/replyFocus';
import { isNestedOverlayOpen } from '../../stores/overlayHost';
import type { Card, OutgoingDestination } from '../../types/api';
import AttachmentPreview, { attachmentKind } from '../attachments/AttachmentPreview.vue';
import { initials } from './cardViewUtils';
import CardContentError from './CardContentError.vue';
import MmSourceBreadcrumb from './MmSourceBreadcrumb.vue';
import Modal from '../Modal.vue';
import ImageLightbox from './ImageLightbox.vue';
import NotesEditor from './NotesEditor.vue';
import ReactionBar from '../composer/ReactionBar.vue';
import { cardReactionTarget } from '../composer/reactionTarget';
import ReplyComposer from '../composer/ReplyComposer.vue';
import { cardReplyTarget } from '../composer/replyTarget';
import CardActions from './CardActions.vue';
import ChannelContextView from './ChannelContextView.vue';
import Hint from '../hints/Hint.vue';
import { buildOnboardingTimeline, isOnboardingCard } from '../../lib/onboardingCard';
import MentionProfilePopover from './MentionProfilePopover.vue';
import SafeMarkdown from '../SafeMarkdown.vue';

const props = defineProps<{
  card: Card;
  onClose: () => void;
  /** Steps 4-7 of the todo tour live in here. Absent outside the tour. */
  tourStep?: number;
}>();

const emit = defineEmits<{ tourClose: [reason: string]; step: [id: string] }>();

// j/k step to the next/previous card in the section; v/l/w/d/b act on this
// card via CardActions' own mutations (see its "Keyboard shortcuts" block);
// z undoes the last status notification; r focuses the reply field. None of this
// goes through the shortcut dispatcher: it refuses while an overlay is open
// (shortcuts.ts), so the modal owns these itself - same guards minus that
// check. Arrows stay free for thread scrolling.
const KEY = {
  next: shortcutKey('kaart.next'),
  previous: shortcutKey('kaart.previous'),
  undo: shortcutKey('undo'),
  reply: shortcutKey('kaart.reply'),
  complete: shortcutKey('kaart.complete'),
  backlog: shortcutKey('kaart.backlog'),
  switchTrack: shortcutKey('kaart.switchTrack'),
  doeNu: shortcutKey('kaart.doeNu'),
  bubble: shortcutKey('kaart.bubble'),
};
const HANDLED_KEYS = new Set(Object.values(KEY));

// v/l/w/b leave this card's section, so "done" means move on - to the next
// card in the pre-mutation group, or close if this was the last one. d stays
// on purpose (see onStepKeydown below); z stays too, there's nothing to move
// on from.
function advanceOrClose(nextId: string | null) {
  if (nextId) emit('step', nextId);
  else props.onClose();
}

function onStepKeydown(e: KeyboardEvent) {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  if (!HANDLED_KEYS.has(e.key)) return;
  if (isEditableTarget(e)) return;
  if (!shortcutsEnabled.value) return;
  // The image lightbox (or a time-picker) can render above this modal without
  // closing it; acting on the card underneath would be invisible and wrong.
  if (isNestedOverlayOpen()) return;

  if (e.key === KEY.next || e.key === KEY.previous) {
    const nextId = getAdjacentCardInGroup(props.card.id, e.key === KEY.next ? 1 : -1);
    if (!nextId) return;
    e.preventDefault();
    emit('step', nextId);
    return;
  }

  // Undo works from inside the open card too: the document-level 'z'
  // (shortcuts.ts) refuses to fire while this modal is open.
  if (e.key === KEY.undo) {
    if (!undoLatest()) return;
    e.preventDefault();
    return;
  }

  // The card is already open, so no requestReplyFocus()/consumeReplyFocus()
  // round-trip (that machinery is for 'r' opening a card from the list) -
  // just call the composer's own focus(), which already tolerates its Tiptap
  // editor not existing yet (see MessageEditor.vue). Absent entirely for
  // non-Mattermost cards (ReplyComposer is v-if'd), hence the guard.
  if (e.key === KEY.reply) {
    if (!replyComposerRef.value) return;
    e.preventDefault();
    replyComposerRef.value.focus();
    return;
  }

  // The demo card's actions are `inert` in the template - match that here so
  // a shortcut can't do what a click can't.
  if (demo.value) return;

  // Computed BEFORE the mutation: once the card leaves the group (v/l/w/b),
  // it is no longer findable as "adjacent" to itself.
  const nextId = getAdjacentCardInGroup(props.card.id, 1);

  if (e.key === KEY.complete) {
    if (cardActionsRef.value?.runComplete()) { e.preventDefault(); advanceOrClose(nextId); }
    return;
  }
  if (e.key === KEY.backlog) {
    if (cardActionsRef.value?.runBacklog()) { e.preventDefault(); advanceOrClose(nextId); }
    return;
  }
  if (e.key === KEY.switchTrack) {
    if (cardActionsRef.value?.runSwitchTrack()) { e.preventDefault(); advanceOrClose(nextId); }
    return;
  }
  if (e.key === KEY.doeNu) {
    if (cardActionsRef.value?.runDoeNu()) e.preventDefault();
    return;
  }
  if (e.key === KEY.bubble) {
    if (cardActionsRef.value?.runOpenBubble(() => advanceOrClose(nextId))) e.preventDefault();
    return;
  }
}

onMounted(() => document.addEventListener('keydown', onStepKeydown, true));
onUnmounted(() => document.removeEventListener('keydown', onStepKeydown, true));

// The onboarding card is no real Mattermost post: no channel to fetch, nothing it
// could send. Its controls stay visible but inert, so the tour can point at them.
const demo = computed(() => isOnboardingCard(props.card));
const demoTimeline = computed(() => (demo.value ? buildOnboardingTimeline(new Date()) : undefined));

// The shared Modal (Modal.vue) owns the overlay, focus trap, scroll-lock,
// Escape and backdrop-click; its `close` event is wired to onClose.

// --- Mattermost source data ---
const sd = computed(() => props.card.source_data);
const serverBadge = useAccountBadge(() => props.card);

// The message itself: same query the list runs, for one card. It usually costs
// no request - the list fetched this card moments ago (see api/cardContent).
const contentLookup = useCardsContent(computed(() => [props.card.id]));
const content = computed(() => contentLookup.value.content(props.card.id));
const contentMissing = computed(() => contentLookup.value.isMissing(props.card.id));

// What the reply composer answers. Rebuilt per card, and the composer is keyed
// on the same id so it picks the new one up.
const replyTarget = computed(() =>
  cardReplyTarget({
    cardId: props.card.id,
    card: () => props.card,
    cardContent: () => content.value,
    track: props.card.track,
    accountId: props.card.account_id,
  }),
);
const bodyPlaceholder = computed(() => cardBodyPlaceholder(contentLookup.value));

// The header is a breadcrumb, not a title, so the dialog needs a name of its own:
// nldd-window takes aria-label, never aria-labelledby.
const dialogLabel = computed(() => {
  const channel = content.value?.channel_display_name || sd.value?.channel_name;
  return channel ? `Kaartdetails: ${channel}` : 'Kaartdetails';
});

// A step (j/k, or v/l/w/b advancing) swaps the whole dialog in place - only
// the aria-label changes, and a label change on an open dialog is not
// announced. Say who and where explicitly. Skips the initial open (dialogLabel
// covers that) and a step refused at a group edge (card.id never changes then).
watch(
  () => props.card.id,
  () => {
    const author = content.value?.author_display_name;
    const channel = content.value?.channel_display_name || sd.value?.channel_name;
    announce(author && channel ? `Kaart van ${author} in ${channel}` : dialogLabel.value);
  },
);

const settings = useSettings();
const scheme = computed(() => mmSchemeFor(settings.data.value?.open_links_in_desktop_app ?? false));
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
  scheme: () => scheme.value,
});

const sourceLink = computed(() => {
  const url = sd.value.permalink ? toMmUrl(sd.value.permalink, scheme.value) : null;
  if (!url) return null;
  const label = scheme.value === 'mattermost' ? 'Openen in desktop-app' : 'Openen in browser';
  const newTab = scheme.value === 'https';
  return { href: url, label, newTab };
});

// --- Author meta ---
const authorName = computed(
  () => content.value?.author_display_name || content.value?.author_username || '',
);
const formattedDate = computed(() => {
  const posted = content.value?.posted_at;
  if (!posted) return '';
  return new Date(posted).toLocaleString('nl-NL', { dateStyle: 'full', timeStyle: 'short' });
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
const {
  isOpen: lightboxOpen,
  currentImage,
  position: lightboxPosition,
  openImages,
  next: lightboxNext,
  prev: lightboxPrev,
  close: closeLightbox,
} = useImageLightbox();

// --- Notes ---
// cardId comes from NotesEditor's own (frozen-on-unmount) prop, not a live
// props.card.id read, which would retarget a save still in flight when the
// user steps to another card - see NotesEditor's :key="card.id" below.
const updateNotes = useUpdateNotes();
function saveNotes(cardId: string, md: string) {
  updateNotes.mutate({ id: cardId, notes: md });
}

// --- Section visibility (notes editor) ---
// Notes default to hidden unless the card already has content. User choice is
// persisted per card in LocalStorage.
const { showNotes, toggleNotes } = useCardSectionVisibility(
  () => props.card.id,
  () => Boolean(props.card.notes && props.card.notes.trim()),
);

// 'r' (CardRow.vue): the shortcut sets a pending focus request before opening
// this modal. Honor it on Modal's `open`, not in onMounted: nldd-window's
// `_manageFocus()` steals focus to the dialog itself (nothing here carries
// `autofocus`) and dispatches `open` only afterwards, so `open` is the first
// moment a focus() call cannot be undone by nldd-window. ReplyComposer's
// focus() still has to tolerate its Tiptap editor not existing yet - see
// MessageEditor.vue.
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

// A coach-mark and this dialog both live in the top layer, where the element
// promoted last paints on top. A tour step lit before showModal() therefore ends
// up *under* the modal - present, visible, and invisible - until something
// re-promotes it, which is why one Tab used to reveal it. `open` fires after
// showModal(), so that is when the in-card steps may light up.
const dialogOpen = ref(false);
const tourStepInDialog = computed(() => (dialogOpen.value ? props.tourStep : undefined));

function onModalOpen() {
  dialogOpen.value = true;
  if (consumeReplyFocus(props.card.id)) replyComposerRef.value?.focus();
}

// Stepping (j/k) reuses this component instance rather than remounting the
// dialog, so it must reset what a fresh mount would otherwise reset for free:
// the thread stays collapsed for the new card (also drops ThreadView, which
// would otherwise keep showing the previous card's thread), and the reading
// position goes back to the top.
const modalRef = ref<InstanceType<typeof Modal> | null>(null);
const cardActionsRef = ref<InstanceType<typeof CardActions> | null>(null);
watch(
  () => props.card.id,
  () => {
    threadOpen.value = false;
    modalRef.value?.scrollToTop();
    // Anchored to a message DOM node the content swap just detached, and it
    // would otherwise keep showing the previous card's user.
    closeMentionPopover();
  },
);
</script>

<template>
  <Modal
    ref="modalRef"
    size="lg"
    labelledby="modal-title"
    :accessible-label="dialogLabel"
    :class="$style.cardModal"
    :style="{ '--modal-body-padding': '0' }"
    @close="onClose"
    @open="onModalOpen"
  >
    <template #header>
      <h2
        id="modal-title"
        :class="$style.title"
      >
        <MmSourceBreadcrumb
          :sd="sd"
          :content="content"
          :missing="contentMissing"
          :scheme="scheme"
          :server="serverBadge?.label"
          :server-url="serverBadge?.url"
        />
      </h2>
      <nldd-icon-button
        v-if="sourceLink"
        appearance="neutral-transparent"
        icon="square-arrow-right-top"
        :accessible-label="sourceLink.label"
        :href="sourceLink.href"
        :target="sourceLink.newTab ? '_blank' : undefined"
      />
      <nldd-icon-button
        v-if="sourceLink"
        appearance="neutral-transparent"
        :icon="ACTION_ICON.copyLink"
        accessible-label="Kopieer link"
        data-testid="modal-copy-link"
        @click="copyMmLink(sourceLink.href)"
      />
    </template>

    <div :class="$style.body">
      <!-- Tied to the message below it: an open panel draws its own author
           line, and this one would strand a name above someone else's rows. -->
      <div
        v-if="content && !panelShowsMessage"
        :class="$style.meta"
      >
        <nldd-avatar
          size="24"
          :src="content.author_id && card.account_id
            ? mmAvatarUrl(content.author_id, card.account_id, content.author_avatar_version)
            : undefined"
          :name="authorName"
          :initials="initials(authorName)"
          decorative
        />
        <strong>{{ authorName }}</strong>
        <span
          :class="$style.metaSep"
          aria-hidden="true"
        >·</span>
        <span :class="$style.muted">{{ formattedDate }}</span>
      </div>

      <!-- Until an open panel draws the message itself. One that is loading,
           empty or failed does not, and hiding it then leaves nothing to read. -->
      <template v-if="!panelShowsMessage">
        <CardContentError :content="contentLookup" />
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
          :account-id="props.card.account_id"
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
            @click.prevent.stop="openImages(lightboxImages, i)"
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

      <!-- Lightbox -->
      <ImageLightbox
        v-if="lightboxOpen && currentImage"
        :src="currentImage.src"
        :alt="currentImage.alt"
        :position="lightboxPosition ?? undefined"
        :on-prev="lightboxPrev"
        :on-next="lightboxNext"
        :on-close="closeLightbox"
      />

      <!-- Panel toggles: a row of controls on the message above, sitting
           directly above the reply composer they lead into. -->
      <div
        v-if="contextAvailable || threadAvailable"
        :class="$style.panelToggles"
      >
        <Hint
          :active="tourStepInDialog === 4"
          text="Het gesprek eromheen"
          supporting-text="Wat er in het kanaal voor en na dit bericht staat, met de antwoorden erop dichtgeklapt. Vouw het hier uit."
          placement="auto"
          @close="emit('tourClose', $event)"
        >
          <button
            v-if="contextAvailable"
            type="button"
            :class="$style.panelToggle"
            :aria-expanded="contextOpen"
            @click="toggleContext"
          >
            <nldd-icon
              :icon="PANEL_ICON.context"
              size="16"
            /> {{ contextToggleLabel }}
          </button>
        </Hint>
        <button
          v-if="threadAvailable"
          type="button"
          :class="$style.panelToggle"
          :aria-expanded="threadOpen"
          @click="toggleThread"
        >
          <nldd-icon
            :icon="PANEL_ICON.thread"
            size="16"
          /> {{ threadToggleLabel }}
        </button>
      </div>

      <!-- Reply composer (Mattermost cards only) -->
      <section
        v-if="card.source === 'mattermost'"
        :class="$style.replySection"
      >
        <h3 :class="$style.sectionHeader">
          <template v-if="replyHeaderParts && replyHeaderParts.name">
            Nieuw bericht {{ replyHeaderParts.lead }} <strong>{{ replyHeaderParts.name }}</strong>
          </template>
          <template v-else-if="replyHeaderParts">
            Nieuw bericht {{ replyHeaderParts.lead }}
          </template>
          <template v-else>
            Antwoord in thread
          </template>
        </h3>
        <Hint
          :active="tourStepInDialog === 5"
          text="Antwoorden"
          :supporting-text="`Je reageert hier, en het antwoord komt gewoon in Mattermost terecht.\nOpmaak, bijlagen en emoji kan via de balk. Markdown wordt ook ondersteund.`"
          placement="auto"
          @close="emit('tourClose', $event)"
        >
          <ReplyComposer
            :key="card.id"
            ref="replyComposerRef"
            :target="replyTarget"
            :disabled="demo"
            :hint-active="tourStepInDialog === 7"
            hint-text="Nu of later versturen"
            :hint-supporting-text="`Verzend stuurt je antwoord meteen.\nVia het pijltje plan je het in voor later.`"
            @hint-close="emit('tourClose', $event)"
          />
        </Hint>
      </section>

      <!-- Notes (toggleable) -->
      <section
        v-if="showNotes"
        :class="$style.notesSection"
      >
        <h3 :class="$style.notesHeader">
          Mijn notities
        </h3>
        <NotesEditor
          :key="card.id"
          :card-id="card.id"
          :value="card.notes ?? ''"
          :on-save="saveNotes"
          :error="updateNotes.error.value ? (updateNotes.error.value as Error).message : null"
        />
      </section>

      <!-- inert sits inside the Hint: it applies to the flat tree, so wrapping the
             Hint would make its own callout unclickable too. -->
      <Hint
        :active="tourStepInDialog === 6"
        text="Status en acties"
        :supporting-text="`Hier bepaal je wat er met dit bericht gebeurt: nu doen, later, of er niks meer mee doen (voltooien).\nEn je kunt er notities bij zetten of het naar je leeslijst verplaatsen.`"
        placement="auto"
        @close="emit('tourClose', $event)"
      >
        <div :inert="demo">
          <CardActions
            ref="cardActionsRef"
            :card="card"
            :show-notes="showNotes"
            :on-toggle-notes="toggleNotes"
            :on-completed="onClose"
          />
        </div>
      </Hint>
    </div>

    <!-- Inside the Modal on purpose: a popover outside the open dialog is
         inert, so it would render but not be clickable or reachable by AT. -->
    <MentionProfilePopover
      v-if="mentionPopover"
      :user="mentionPopover.user"
      :account-id="card.account_id"
      :anchor="mentionPopover.anchor"
      @close="closeMentionPopover"
    />
  </Modal>
</template>

<style module>
/* Align the shared Modal's header inset with this modal's wider reading body
   (24px desktop / 8px mobile) so the breadcrumb strip lines up with the message
   column at both breakpoints. Applied to the Modal root, inherited by .header. */
.cardModal {
  --modal-header-inset: var(--primitives-space-24);
}
@media (max-width: 640px) {
  .cardModal {
    --modal-header-inset: var(--primitives-space-8);
  }
}

.title {
  /* The breadcrumb is "where this came from" - quiet metadata, not a heading.
     Kept as an <h2> for the dialog's accessible name only. It grows inside the
     shared Modal header so the source-link sits on the right. */
  flex: 1;
  font-size: var(--primitives-font-size-80);
  font-weight: var(--primitives-font-weight-body-regular);
  color: var(--semantics-content-secondary-color);
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.body {
  /* Reading column: the shared Modal's body padding is zeroed
     (--modal-body-padding: 0), so we pad here to keep the 24px side inset. Small
     top padding so the author row sits close under the source strip. */
  padding: var(--primitives-space-8) var(--primitives-space-24) var(--primitives-space-24);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
}

@media (max-width: 640px) {
  .body {
    padding: var(--primitives-space-12) var(--primitives-space-8);
    gap: var(--primitives-space-12);
  }
  .metaSep {
    display: none;
  }
}

/* The reaction bar is a tail on the preceding message, not a standalone
   section. Pull it almost flush to the message body so it reads as part
   of the post, not as its own section. */
.reactionBarWrap {
  margin-top: calc(var(--primitives-space-4) - var(--primitives-space-16));
}

.meta {
  display: flex;
  gap: var(--primitives-space-8);
  align-items: center;
  flex-wrap: wrap;
  font-size: var(--primitives-font-size-80);
}

.metaSep {
  color: var(--semantics-content-secondary-color);
}


/* The body is a flex column, so a bare button would stretch across it. */
.panelToggles {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: var(--primitives-space-8);
}

.panelToggle {
  display: inline-flex;
  align-items: center;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  background: var(--semantics-surfaces-tinted-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-sm);
  color: var(--semantics-links-color);
  --context-content-color: var(--semantics-links-color);
  cursor: pointer;
  text-align: left;
}
.panelToggle:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-color: var(--semantics-links-color);
}

.muted {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
}

/* Stands in for the message: still loading, or gone from Mattermost. */
.tombstone {
  margin: 0;
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}

.message {
  /* Ruimer ritme dan de kaartrijen: dit is de leesweergave. */
  --wg-prose-gap: var(--primitives-space-12);
  /* Reading measure: prose stops at NLDD's 720px even when the card is wider. */
  max-width: var(--reading-measure);
  line-height: var(--primitives-line-height-snug);
  word-wrap: break-word;
  /* List-card reading column: content width minus card chrome, so the message wraps like the list. */
  max-width: calc(var(--content-max-width) - 2 * var(--primitives-space-40));
}

/* Calm heading scale (matches the composer editor): H1 modest, H5/H6 not below
   body size. */
/* Marked emits <p> inside <li> for loose lists; without zero-margin the
   list-item spreads vertically and the bullet sits next to a half-blank line. */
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

.notesSection {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
  margin-top: var(--primitives-space-8);
}

.notesHeader,
.sectionHeader {
  /* One step above the 18px content it heads. Without a rule an <h3> falls back
     to the UA's 1.17em (21.06px), which is a value nobody chose. */
  font-size: var(--primitives-font-size-200);
  font-weight: var(--primitives-font-weight-body-bold);
  margin: 0;
}

.replySection {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
  margin-top: var(--primitives-space-8);
}
</style>
