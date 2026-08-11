<!--
  Card detail modal. Opens over the focus or reading-list view with full MM post content,
  channel-context and thread toggles, attachment viewer, notes editor and card actions.
-->
<script setup lang="ts">
import { computed, ref } from 'vue';

import { useSettings, useThread, useUpdateNotes } from '../../api/hooks';
import { useAccountBadge } from '../../composables/useAccountBadge';
import { useCardSectionVisibility } from '../../composables/useCardSectionVisibility';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { useMentionPopover } from '../../composables/useMentionPopover';
import { useMessageMentions } from '../../composables/useMessageMentions';
import { PANEL_ICON } from '../../lib/cardIcons';
import { renderSafeMarkdown } from '../../lib/markdown';
import { mmSchemeFor, toMmUrl } from '../../lib/mmLinks';
import type { Card } from '../../types/api';
import AttachmentPreview, { attachmentKind } from '../attachments/AttachmentPreview.vue';
import { initials } from './cardViewUtils';
import MmSourceBreadcrumb from './MmSourceBreadcrumb.vue';
import Modal from '../Modal.vue';
import ImageLightbox from './ImageLightbox.vue';
import NotesEditor from './NotesEditor.vue';
import ReactionBar from '../composer/ReactionBar.vue';
import ReplyComposer from '../composer/ReplyComposer.vue';
import CardActions from './CardActions.vue';
import ChannelContextView from './ChannelContextView.vue';
import Hint from '../hints/Hint.vue';
import { buildOnboardingTimeline, isOnboardingCard } from '../../lib/onboardingCard';
import MentionProfilePopover from './MentionProfilePopover.vue';

const props = defineProps<{
  card: Card;
  onClose: () => void;
  /** Steps 5-8 of the inbox tour live in here. Absent outside the tour. */
  tourStep?: number;
}>();

const emit = defineEmits<{ tourClose: [reason: string] }>();

// The onboarding card is no real Mattermost post: no channel to fetch, nothing it
// could send. Its controls stay visible but inert, so the tour can point at them.
const demo = computed(() => isOnboardingCard(props.card));
const demoTimeline = computed(() => (demo.value ? buildOnboardingTimeline(new Date()) : undefined));

// The shared Modal (Modal.vue) owns the overlay, focus trap, scroll-lock,
// Escape and backdrop-click; its `close` event is wired to onClose.

// --- Mattermost source data ---
const sd = computed(() => props.card.source_data);
const serverBadge = useAccountBadge(() => props.card);

// The header is a breadcrumb, not a title, so the dialog needs a name of its own:
// nldd-window takes aria-label, never aria-labelledby.
const dialogLabel = computed(() => {
  const channel = sd.value?.channel_display_name || sd.value?.channel_name;
  return channel ? `Kaartdetails: ${channel}` : 'Kaartdetails';
});

const settings = useSettings();
const scheme = computed(() => mmSchemeFor(settings.data.value?.open_links_in_desktop_app ?? false));
const mentions = useMessageMentions({
  cardId: () => props.card.id,
  channelId: () => sd.value.channel_id,
  texts: () => [sd.value.message],
  permalink: () => sd.value.permalink,
  scheme: () => scheme.value,
});
const {
  popover: mentionPopover,
  bind: bindMentions,
  close: closeMentionPopover,
} = useMentionPopover(() => mentions.value);

const sourceLink = computed(() => {
  const url = sd.value.permalink ? toMmUrl(sd.value.permalink, scheme.value) : null;
  if (!url) return null;
  const label = scheme.value === 'mattermost' ? 'Openen in desktop-app' : 'Openen in browser';
  const newTab = scheme.value === 'https';
  return { href: url, label, newTab };
});

// --- Author meta ---
const formattedDate = computed(() =>
  new Date(sd.value.posted_at).toLocaleString('nl-NL', {
    dateStyle: 'full',
    timeStyle: 'short',
  }),
);

// --- Panel toggles ---
// Two readings of the same messages: the channel around the post, which folds
// the thread down to what places the saved message, and the thread on its own.
const replyCount = computed(() => sd.value.reply_count ?? 0);
const isReply = computed(() => Boolean(sd.value.thread_root_id));
const hasReplies = computed(() => replyCount.value > 0);
const threadAvailable = computed(() => !demo.value && (isReply.value || hasReplies.value));
const contextAvailable = computed(() => demo.value || Boolean(sd.value.channel_id));
const threadOpen = ref(false);
const contextOpen = ref(false);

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
const { data: threadData } = useThread(props.card.id, !demo.value);
const savedPostReactions = computed(
  () => threadData.value?.messages.find((m) => m.is_saved)?.reactions ?? [],
);
const currentMmUser = computed(() => threadData.value?.current_user ?? null);

// --- Attachments ---
const attachments = computed(() => sd.value.attachments ?? []);
const imageAttachments = computed(() => attachments.value.filter((a) => attachmentKind(a) === 'image'));
const fileAttachments = computed(() => attachments.value.filter((a) => attachmentKind(a) !== 'image'));

// --- Lightbox ---
const { isOpen: lightboxOpen, currentImage, openImage, close: closeLightbox } = useImageLightbox();

// --- Notes ---
const updateNotes = useUpdateNotes();
function saveNotes(md: string) {
  updateNotes.mutate({ id: props.card.id, notes: md });
}

// --- Section visibility (notes editor) ---
// Notes default to hidden unless the card already has content. User choice is
// persisted per card in LocalStorage.
const { showNotes, toggleNotes } = useCardSectionVisibility(
  props.card.id,
  Boolean(props.card.notes && props.card.notes.trim()),
);
</script>

<template>
  <Modal
    size="lg"
    labelledby="modal-title"
    :accessible-label="dialogLabel"
    :class="$style.cardModal"
    :style="{ '--modal-body-padding': '0' }"
    @close="onClose"
  >
    <template #header>
      <h2
        id="modal-title"
        :class="$style.title"
      >
        <MmSourceBreadcrumb
          :sd="sd"
          :scheme="scheme"
          :server="serverBadge?.label"
          :server-url="serverBadge?.url"
        />
      </h2>
      <nldd-icon-button
        v-if="sourceLink"
        variant="neutral-transparent"
        icon="square-arrow-right-top"
        :accessible-label="sourceLink.label"
        :href="sourceLink.href"
        :target="sourceLink.newTab ? '_blank' : undefined"
      />
    </template>

    <div :class="$style.body">
      <!-- Mattermost message details -->
      <div :class="$style.meta">
        <nldd-avatar
          size="24"
          :src="sd.author_id && card.account_id
            ? `/api/mm/avatar/${sd.author_id}?v=${sd.author_avatar_version ?? ''}&account_id=${card.account_id}`
            : undefined"
          :name="sd.author_display_name || sd.author_username"
          :initials="initials(sd.author_display_name || sd.author_username)"
          decorative
        />
        <strong>{{ sd.author_display_name || sd.author_username }}</strong>
        <span
          :class="$style.metaSep"
          aria-hidden="true"
        >·</span>
        <span :class="$style.muted">{{ formattedDate }}</span>
      </div>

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
      />

      <!-- Message + attachments when neither panel is open -->
      <template v-if="!contextOpen && !threadOpen">
        <div
          :ref="bindMentions"
          :class="[$style.message, 'wg-prose']"
          v-html="renderSafeMarkdown(sd.message, mentions, props.card.account_id)"
        />

        <!-- Image attachments -->
        <div
          v-if="imageAttachments.length > 0"
          :class="$style.attachments"
        >
          <button
            v-for="att in imageAttachments"
            :key="att.id"
            type="button"
            :class="[$style.thumbButton, $style.attachmentLink]"
            :aria-label="`Afbeelding ${att.name || 'bijlage'} vergroten`"
            @click.prevent.stop="openImage(`/api/mm/file/${att.id}?account_id=${card.account_id ?? ''}`, att.name || 'bijlage')"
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
            :card-id="card.id"
            :post-id="card.source_id"
            :reactions="savedPostReactions"
            :account-id="card.account_id"
            :current-user="currentMmUser"
          />
        </div>
      </template>

      <!-- Lightbox -->
      <ImageLightbox
        v-if="lightboxOpen && currentImage"
        :src="currentImage.src"
        :alt="currentImage.alt"
        :on-close="closeLightbox"
      />

      <!-- Panel toggles: a row of controls on the message above, sitting
           directly above the reply composer they lead into. -->
      <div
        v-if="contextAvailable || threadAvailable"
        :class="$style.panelToggles"
      >
        <Hint
          :active="tourStep === 5"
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
              :name="PANEL_ICON.context"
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
            :name="PANEL_ICON.thread"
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
          Antwoord in thread
        </h3>
        <Hint
          :active="tourStep === 6"
          text="Antwoorden"
          :supporting-text="`Je reageert hier, en het antwoord komt gewoon in Mattermost terecht.\nOpmaak, bijlagen en emoji kan via de balk. Markdown wordt ook ondersteund.`"
          placement="auto"
          @close="emit('tourClose', $event)"
        >
          <ReplyComposer
            :card-id="card.id"
            :card-track="card.track"
            :account-id="card.account_id"
            :disabled="demo"
            :hint-active="tourStep === 8"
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
          :value="card.notes ?? ''"
          :on-save="saveNotes"
          :error="updateNotes.error.value ? (updateNotes.error.value as Error).message : null"
        />
      </section>

      <!-- inert sits inside the Hint: it applies to the flat tree, so wrapping the
             Hint would make its own callout unclickable too. -->
      <Hint
        :active="tourStep === 7"
        text="Status en acties"
        :supporting-text="`Hier bepaal je wat er met dit bericht gebeurt: nu doen, later, of er niks meer mee doen (voltooien).\nEn je kunt er notities bij zetten of het naar je leeslijst verplaatsen.`"
        placement="auto"
        @close="emit('tourClose', $event)"
      >
        <div :inert="demo">
          <CardActions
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

.message {
  /* Ruimer ritme dan de kaartrijen: dit is de leesweergave. */
  --wg-prose-gap: var(--primitives-space-12);
  /* Reading measure: prose stops at NLDD's 720px even when the card is wider. */
  max-width: var(--reading-measure);
  line-height: var(--primitives-line-height-snug);
  color: var(--semantics-content-color);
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
