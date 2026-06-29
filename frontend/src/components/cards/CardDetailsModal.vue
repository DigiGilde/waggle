<!--
  Card detail modal. Opens over the focus or reading-list view with full MM post content,
  thread toggle, attachment viewer, notes editor and card actions.

  A11y:
  - role="dialog" + aria-modal="true" + aria-labelledby="modal-title"
  - Focus trap via useFocusTrap (Tab/Shift+Tab stays inside modal)
  - Escape key closes the modal
  - Click on backdrop closes the modal
-->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';

import { useSettings, useThread, useUpdateNotes } from '../../api/hooks';
import { useAccountBadge } from '../../composables/useAccountBadge';
import { useCardSectionVisibility } from '../../composables/useCardSectionVisibility';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { useMentionPopover } from '../../composables/useMentionPopover';
import { useFocusTrap } from '../../composables/useFocusTrap';
import { useScrollLock } from '../../composables/useScrollLock';
import { useMessageMentions } from '../../composables/useMessageMentions';
import { renderSafeMarkdown } from '../../lib/markdown';
import { mmSchemeFor, toMmUrl } from '../../lib/mmLinks';
import type { Card, MattermostSourceData } from '../../types/api';
import { attachmentKind } from '../attachments/AttachmentPreview.vue';
import { formatFileSize, initials, isInlineFileMime } from './cardViewUtils';
import MmSourceBreadcrumb from './MmSourceBreadcrumb.vue';
import ImageLightbox from './ImageLightbox.vue';
import NotesEditor from './NotesEditor.vue';
import ReactionBar from '../composer/ReactionBar.vue';
import ReplyComposer from '../composer/ReplyComposer.vue';
import CardActions from './CardActions.vue';
import ThreadView from './ThreadView.vue';
import MentionProfilePopover from './MentionProfilePopover.vue';

const props = defineProps<{
  card: Card;
  onClose: () => void;
}>();

const modalRef = ref<HTMLElement | null>(null);

// Focus trap: traps Tab/Shift+Tab inside modal, restores focus on close.
useFocusTrap(modalRef);

// Body-scroll-lock: the page behind the modal stays put while it's open.
useScrollLock();

// Escape key closes the modal.
function onEsc(e: KeyboardEvent) {
  if (e.key === 'Escape') props.onClose();
}
onMounted(() => document.addEventListener('keydown', onEsc));
onUnmounted(() => document.removeEventListener('keydown', onEsc));

// --- Mattermost source data ---
const sd = computed(() => props.card.source_data as MattermostSourceData);
const serverBadge = useAccountBadge(() => props.card);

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

// --- Thread toggle ---
const replyCount = computed(() => sd.value.reply_count ?? 0);
const isReply = computed(() => Boolean(sd.value.thread_root_id));
const hasReplies = computed(() => replyCount.value > 0);
const threadAvailable = computed(() => isReply.value || hasReplies.value);
const threadOpen = ref(false);

const toggleLabel = computed(() => {
  if (threadOpen.value) return 'Verberg thread';
  if (isReply.value) return 'Dit bericht hoort bij een thread. Toon alle berichten';
  if (hasReplies.value) {
    return `Op dit bericht volgden ${replyCount.value} ${replyCount.value === 1 ? 'reactie' : 'reacties'}. Toon de hele thread`;
  }
  return 'Toon thread in context';
});

// Avatar fallback: set to true when the <img> fails to load. We use reactive
// state (instead of DOM-mutation in an `@error` handler) because strict CSP
// blocks inline-style writes, and a class-rule's display: inline-flex would
// override the HTML5 `hidden` attribute anyway.
const authorAvatarError = ref(false);

// Fetch thread eagerly so saved-post reactions are visible without opening the thread-view.
const { data: threadData } = useThread(props.card.id, true);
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

// --- Section visibility (notes editor + reply composer) ---
// Notes default to hidden unless the card already has content; reply composer
// is shown by default. User choice is persisted per card in LocalStorage.
const { showNotes, showReply, toggleNotes, toggleReply } = useCardSectionVisibility(
  props.card.id,
  Boolean(props.card.notes && props.card.notes.trim()),
);
</script>

<template>
  <!-- Backdrop - click closes modal -->
  <div :class="$style.overlay" @click="onClose" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <!-- Modal panel - stop click propagation so backdrop click doesn't close when clicking inside -->
    <div
      ref="modalRef"
      :class="$style.modal"
      tabindex="-1"
      @click.stop
    >
      <header :class="$style.header">
        <div :class="$style.headerSource">
          <h2 id="modal-title" :class="$style.title">
            <MmSourceBreadcrumb
              :sd="sd"
              :scheme="scheme"
              :server="serverBadge?.label"
              :server-url="serverBadge?.url"
            />
          </h2>
        </div>
        <div :class="$style.headerActions">
          <a
            v-if="sourceLink"
            :class="$style.iconButton"
            :href="sourceLink.href"
            :target="sourceLink.newTab ? '_blank' : undefined"
            :rel="sourceLink.newTab ? 'noopener noreferrer' : undefined"
            :title="sourceLink.label"
            :aria-label="sourceLink.label"
          >
            <nldd-icon name="square-arrow-right-top" size="md" aria-hidden="true" />
          </a>
          <button
            type="button"
            :class="$style.iconButton"
            title="Sluiten"
            aria-label="Sluiten"
            @click="onClose"
          >
            <nldd-icon name="dismiss" size="md" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div :class="$style.body">
        <!-- Mattermost message details -->
        <div :class="$style.meta">
          <img
            v-if="sd.author_id && card.account_id && !authorAvatarError"
            :class="$style.metaAvatarImg"
            :src="`/api/mm/avatar/${sd.author_id}?v=${sd.author_avatar_version ?? ''}&account_id=${card.account_id}`"
            alt=""
            loading="lazy"
            @error="authorAvatarError = true"
          />
          <span v-else :class="$style.metaAvatar" aria-hidden="true">
            {{ initials(sd.author_display_name || sd.author_username) }}
          </span>
          <strong>{{ sd.author_display_name || sd.author_username }}</strong>
          <span :class="$style.metaSep" aria-hidden="true">·</span>
          <span :class="$style.muted">{{ formattedDate }}</span>
        </div>

        <button
          v-if="threadAvailable"
          type="button"
          :class="$style.threadToggle"
          @click="threadOpen = !threadOpen"
          :aria-expanded="threadOpen"
        >
          <nldd-icon name="message-rectangle-text" size="sm" /> {{ toggleLabel }}
        </button>

        <!-- Thread view when expanded -->
        <ThreadView
          v-if="threadOpen"
          :card-id="card.id"
          :account-id="card.account_id"
          :channel-id="sd.channel_id"
          :permalink="sd.permalink"
          :scheme="scheme"
        />

        <!-- Message + attachments when not showing thread -->
        <template v-else>
          <div
            :ref="bindMentions"
            :class="$style.message"
            v-html="renderSafeMarkdown(sd.message, mentions, props.card.account_id)"
          />

          <!-- Image attachments -->
          <div v-if="imageAttachments.length > 0" :class="$style.attachments">
            <button
              v-for="att in imageAttachments"
              :key="att.id"
              type="button"
              :class="[$style.thumbButton, $style.attachmentLink]"
              :aria-label="`Afbeelding ${att.name || 'bijlage'} vergroten`"
              :title="att.name || 'bijlage vergroten'"
              @click.prevent.stop="openImage(`/api/mm/file/${att.id}?account_id=${card.account_id ?? ''}`, att.name || 'bijlage')"
            >
              <img
                :src="`/api/mm/file/${att.id}?account_id=${card.account_id ?? ''}`"
                :alt="att.name || 'bijlage'"
                :class="$style.attachmentImage"
                loading="lazy"
              />
            </button>
          </div>

          <!-- Non-image file attachments -->
          <ul v-if="fileAttachments.length > 0" :class="$style.fileList">
            <li v-for="att in fileAttachments" :key="att.id" :class="$style.fileItem">
              <nldd-icon name="file-text" :class="$style.fileIcon" size="md" aria-hidden="true" />
              <span :class="$style.fileName">{{ att.name || 'bijlage' }}</span>
              <span v-if="formatFileSize(att.size)" :class="$style.fileSize">{{ formatFileSize(att.size) }}</span>
              <a
                :href="`/api/mm/file/${att.id}?account_id=${card.account_id ?? ''}`"
                target="_blank"
                rel="noopener noreferrer"
                :class="$style.fileOpen"
                :title="isInlineFileMime(att.mime_type) ? 'Openen in nieuwe tab' : 'Bestand downloaden'"
              >
                <nldd-icon v-if="isInlineFileMime(att.mime_type)" name="square-arrow-right-top" size="sm" />
                <nldd-icon v-else name="arrow-down-in-bucket" size="sm" />
                {{ isInlineFileMime(att.mime_type) ? 'Openen' : 'Downloaden' }}
              </a>
            </li>
          </ul>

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

        <!-- Reply composer (Mattermost cards only, toggleable) -->
        <section
          v-if="card.source === 'mattermost' && showReply"
          :class="$style.replySection"
        >
          <h3 :class="$style.sectionHeader">Antwoord in thread</h3>
          <ReplyComposer :card-id="card.id" :card-track="card.track" :account-id="card.account_id" />
        </section>

        <!-- Notes (toggleable) -->
        <section v-if="showNotes" :class="$style.notesSection">
          <h3 :class="$style.notesHeader">Mijn notities</h3>
          <NotesEditor
            :value="card.notes ?? ''"
            :on-save="saveNotes"
            :error="updateNotes.error.value ? (updateNotes.error.value as Error).message : null"
          />
        </section>

        <!-- Card actions -->
        <CardActions
          :card="card"
          :show-notes="showNotes"
          :show-reply="showReply"
          :on-toggle-notes="toggleNotes"
          :on-toggle-reply="toggleReply"
          :on-completed="onClose"
        />
      </div>
    </div>

    <MentionProfilePopover
      v-if="mentionPopover"
      :user="mentionPopover.user"
      :account-id="card.account_id"
      :anchor="mentionPopover.anchor"
      @close="closeMentionPopover"
    />
  </div>
</template>

<style module>
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-4);
  z-index: 100;
  backdrop-filter: blur(3px);
}

@media (max-width: 640px) {
  .overlay {
    padding: var(--space-1);
  }
  /* Higher specificity to override source-order for .modal inside .overlay. */
  .overlay .modal {
    max-height: 96vh;
  }
}

.modal {
  background: var(--semantics-surfaces-base-background-color);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  max-width: var(--content-max-width);
  width: 100%;
  max-height: calc(100vh - 2 * var(--space-4));
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.modal:focus {
  outline: none;
}

.header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-3);
  /* Slim source-context strip - no divider; spacing separates it. */
  padding: var(--space-3) var(--space-6) 0;
}

.headerSource {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  flex: 1 1 auto;
}

@media (max-width: 640px) {
  /* Higher specificity to override source-order for .header/.body inside .modal. */
  .modal .header {
    padding: var(--space-3) var(--space-2);
  }
  .modal .body {
    padding: var(--space-3) var(--space-2);
    gap: var(--space-3);
  }
  .modal .metaSep { display: none; }
}

.title {
  /* The breadcrumb is "where this came from" - quiet metadata, not a
     heading. Kept as an <h2> for the dialog's accessible name only. */
  font-size: var(--text-sm);
  font-weight: var(--font-weight-regular);
  color: var(--semantics-content-secondary-color);
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.headerActions {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  /* Negate the rightmost iconButton's own padding so its glyph sits at the
     same modal-inset as the breadcrumb's first glyph on the left. */
  margin-inline-end: calc(-1 * var(--space-1));
}

.iconButton {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: 0;
  padding: var(--space-1);
  border-radius: var(--radius-sm);
  color: var(--semantics-content-secondary-color);
  cursor: pointer;
  text-decoration: none;
}
.iconButton:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
}

.body {
  /* Small top padding so the author row sits close under the source
     strip - header + author read as one block. */
  padding: var(--space-2) var(--space-6) var(--space-6);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* The reaction bar is a tail on the preceding message, not a standalone
   section. Pull it almost flush to the message body so it reads as part
   of the post, not as its own section. */
.reactionBarWrap {
  margin-top: calc(var(--space-1) - var(--space-4));
}

.meta {
  display: flex;
  gap: var(--space-2);
  align-items: center;
  flex-wrap: wrap;
  font-size: var(--text-sm);
}

.metaAvatar,
.metaAvatarImg {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  flex-shrink: 0;
}
.metaAvatar {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-secondary-color);
  font-size: 10px;
  font-weight: var(--font-weight-bold);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.metaAvatarImg {
  object-fit: cover;
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

.metaSep {
  color: var(--semantics-content-secondary-color);
}


.threadToggle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  background: var(--semantics-surfaces-tinted-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-md);
  color: var(--semantics-links-color);
  font-size: var(--text-sm);
  font-family: inherit;
  cursor: pointer;
  align-self: flex-start;
  text-align: left;
}
.threadToggle:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-color: var(--semantics-links-color);
}

.muted {
  color: var(--semantics-content-secondary-color);
  font-size: var(--text-sm);
}

.message {
  font-size: var(--text-base);
  line-height: var(--line-height-normal);
  color: var(--semantics-content-color);
  word-wrap: break-word;
  /* List-card reading column: content width minus card chrome, so the message wraps like the list. */
  max-width: calc(var(--content-max-width) - 2 * var(--space-10));
}

.message :global(p) { margin-bottom: var(--space-3); }
.message :global(p:last-child) { margin-bottom: 0; }
.message :global(strong) { font-weight: var(--font-weight-bold); }
.message :global(em) { font-style: italic; }
/* Calm heading scale (matches the composer editor): H1 modest, H5/H6 not below
   body size. */
.message :global(h1), .message :global(h2), .message :global(h3),
.message :global(h4), .message :global(h5), .message :global(h6) {
  font-weight: var(--font-weight-bold);
  line-height: 1.25;
  margin: 0.5rem 0 0.25rem;
}
.message :global(h1) { font-size: 1.5rem; }
.message :global(h2) { font-size: 1.3rem; }
.message :global(h3) { font-size: 1.15rem; }
.message :global(h4) { font-size: 1.05rem; }
.message :global(h5) { font-size: 1rem; }
.message :global(h6) { font-size: 1rem; color: var(--semantics-content-secondary-color); }
.message :global(code) {
  font-family: var(--font-mono);
  font-size: 0.9em;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 1px 4px;
  border-radius: var(--radius-sm);
}
.message :global(pre) {
  font-family: var(--font-mono);
  padding: var(--space-3);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-radius: var(--radius-md);
  overflow-x: auto;
}
.message :global(a) {
  color: var(--semantics-links-color);
  text-decoration: underline;
}
.message :global(ul), .message :global(ol) {
  padding-left: 1.5rem;
  margin-bottom: var(--space-3);
}
/* Marked emits <p> inside <li> for loose lists; without zero-margin the
   list-item spreads vertically and the bullet sits next to a half-blank line. */
.message :global(li > p) {
  margin: 0;
}
.message :global(li:has(> input[type="checkbox"])) {
  list-style: none;
  margin-left: calc(-1 * var(--space-4));
}
.message :global(input[type="checkbox"]) {
  margin-right: var(--space-1);
  accent-color: var(--semantics-links-color);
}
.message :global(blockquote) {
  border-left: 2px solid var(--semantics-dividers-color);
  padding-left: var(--space-2);
  color: var(--semantics-content-secondary-color);
  margin: 0 0 var(--space-3) 0;
}
.message :global(blockquote:last-child) { margin-bottom: 0; }

.attachments {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.thumbButton {
  background: transparent;
  border: 0;
  padding: 0;
  cursor: zoom-in;
  display: inline-flex;
  border-radius: var(--radius-sm);
}

.attachmentLink {
  display: block;
  line-height: 0;
  border-radius: var(--radius-md);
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

.fileList {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.fileItem {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  background: var(--semantics-surfaces-tinted-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-md);
  font-size: var(--text-sm);
  /* Hug the content; cap to row width so very long names still truncate. */
  width: fit-content;
  max-width: 100%;
}

.fileIcon {
  color: var(--semantics-content-secondary-color);
  flex-shrink: 0;
}

.fileName {
  color: var(--semantics-content-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  /* Cap individual filenames so they truncate before pushing the row to 100%. */
  max-width: 28rem;
}

.fileSize {
  color: var(--semantics-content-secondary-color);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.fileOpen {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  color: var(--semantics-links-color);
  background: var(--semantics-surfaces-base-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-sm);
  font-size: var(--text-xs);
  text-decoration: none;
  flex-shrink: 0;
}
.fileOpen:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-color: var(--semantics-links-color);
}

.notesSection {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.notesHeader,
.sectionHeader {
  font-size: var(--text-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--semantics-content-color);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin: 0;
}

.replySection {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
</style>
