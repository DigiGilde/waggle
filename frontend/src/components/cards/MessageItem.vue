<!-- One rendered Mattermost message: avatar, meta, body, attachments, reactions. -->
<script setup lang="ts">
import { ref } from 'vue';

import type { MentionMap } from '../../lib/mentions';
import { authorName } from '../../lib/messageAuthor';
import { mmAvatarUrl } from '../../lib/mmLinks';
import { formatRelative } from '../../lib/timeFormat';
import type { LightboxImage } from '../../composables/useImageLightbox';
import type { Reactor, ThreadAttachment, ThreadMessage } from '../../types/api';
import AttachmentPreview, { attachmentKind } from '../attachments/AttachmentPreview.vue';
import { initials } from './cardViewUtils';
import ReactionBar from '../composer/ReactionBar.vue';
import type { ReactionTarget } from '../composer/reactionTarget';
import SafeMarkdown from '../SafeMarkdown.vue';

const props = defineProps<{
  msg: ThreadMessage;
  /** Where a reaction is written: a card's post and a Postvak message take
   *  different routes, and the bar below only knows this object. */
  target: ReactionTarget;
  accountId: string | null;
  mentions: MentionMap;
  currentUser: Reactor | null;
  indented?: boolean;
  /** The caller offers an add-reaction control of its own (the Postvak's
   *  floating action bar), so this message's own inline one stays off. */
  hideAddReaction?: boolean;
  /** The Postvak stream dates every message relatively, so a thread's own
   *  message may not arrive in the card view's absolute notation beside it. */
  relativeTime?: boolean;
  /** Newer than the reader's cursor in the Postvak stream. No frame of its own:
   *  read history there is on request, so nothing marks where it ends. */
  unread?: boolean;
  /** Makes the message a keyboard-navigation unit in the Postvak stream. It
   *  gets `tabindex="-1"`: reachable with the arrows, never a Tab stop, so the
   *  tab order through a row stays header -> menu -> the actions per message. */
  navId?: string;
}>();

/** Every image of the message, so the lightbox can step through them.
 *  `focusAddReaction`: the caller's add-reaction control should take focus. */
const emit = defineEmits<{ openImages: [images: LightboxImage[], index: number]; focusAddReaction: [] }>();

const reactionBar = ref<{ toggle: (emoji: string) => void } | null>(null);

/** The caller's own add-reaction control writes through this message's bar, so
 *  both routes end up in one row. */
defineExpose({ toggleReaction: (emoji: string) => reactionBar.value?.toggle(emoji) });

function formatPosted(postedAt: string): string {
  if (props.relativeTime) return formatRelative(postedAt);
  return new Date(postedAt).toLocaleString('nl-NL', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function images(): ThreadAttachment[] {
  return (props.msg.attachments ?? []).filter((a) => attachmentKind(a) === 'image');
}

function files(): ThreadAttachment[] {
  return (props.msg.attachments ?? []).filter((a) => attachmentKind(a) !== 'image');
}

function fileUrl(id: string): string {
  return `/api/mm/file/${id}?account_id=${props.accountId ?? ''}`;
}

function lightboxImages(): LightboxImage[] {
  return images().map((att) => ({ src: fileUrl(att.id), alt: att.name || 'bijlage' }));
}
</script>

<template>
  <li
    :class="[$style.message, msg.is_saved ? $style.messageSaved : '', indented ? $style.messageReply : '']"
    :data-post-id="msg.post_id"
    :data-saved="msg.is_saved ? 'true' : undefined"
    :data-indented="indented ? 'true' : undefined"
    :data-unread="unread ? 'true' : undefined"
    :data-nav-id="navId"
    :tabindex="navId ? -1 : undefined"
    :aria-current="msg.is_saved || unread ? 'true' : undefined"
  >
    <!-- A floating action bar the caller brings; it overlays this corner, which
         is what the position rule below is for. -->
    <slot name="actions" />
    <div :class="$style.avatarCol">
      <nldd-avatar
        size="32"
        :src="msg.author_id && accountId
          ? mmAvatarUrl(msg.author_id, accountId, msg.author_avatar_version)
          : undefined"
        :name="authorName(msg)"
        :initials="initials(authorName(msg))"
        decorative
      />
    </div>

    <div :class="$style.meta">
      <span :class="$style.author">{{ authorName(msg) }}</span>
      <span :class="$style.time">{{ formatPosted(msg.posted_at) }}</span>
    </div>

    <div :class="$style.content">
      <SafeMarkdown
        :class="[$style.body, 'wg-prose']"
        :source="msg.message"
        :mentions="mentions"
        :account-id="accountId"
      />
      <div
        v-if="(msg.attachments ?? []).length > 0"
        :class="$style.attachments"
      >
        <button
          v-for="(att, i) in images()"
          :key="att.id"
          type="button"
          :class="$style.thumbButton"
          :aria-label="`Afbeelding ${att.name || 'bijlage'} vergroten`"
          @click.prevent.stop="emit('openImages', lightboxImages(), i)"
        >
          <img
            :class="$style.thumb"
            :src="fileUrl(att.id)"
            :alt="att.name || 'bijlage'"
            loading="lazy"
          >
        </button>
        <!-- The file cards a card draws: HTML, PDF, text and video open in
             their preview, the rest downloads. -->
        <AttachmentPreview
          v-if="files().length > 0"
          :class="$style.files"
          :attachments="files()"
          :account-id="accountId"
        />
      </div>
      <div :class="$style.reactionBarWrap">
        <ReactionBar
          ref="reactionBar"
          :target="target"
          :post-id="msg.post_id"
          :reactions="msg.reactions ?? []"
          :account-id="accountId"
          :current-user="currentUser"
          :hide-add="hideAddReaction"
          @focus-add="emit('focusAddReaction')"
        />
      </div>
    </div>
  </li>
</template>

<style module>
.message {
  /* An action bar the caller slots in overlays this corner. */
  position: relative;
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr);
  gap: var(--primitives-space-8) var(--primitives-space-12);
  padding: var(--primitives-space-12);
  border-radius: var(--primitives-corner-radius-sm);
  background: var(--semantics-surfaces-base-background-color);
  border: 1px solid transparent;
}

/* The saved message singled out inside its context on a card, rather than the
   context being cut away. An unread message in the Postvak stream gets no
   frame: the row opens at the first unread one, so everything below is new.
   The inset ring is what makes the frame read at 1px on a tinted surface. */
.messageSaved {
  background: var(--semantics-surfaces-tinted-background-color);
  border-color: var(--semantics-links-color);
  box-shadow: 0 0 0 1px var(--semantics-links-color) inset;
}

.messageReply {
  margin-left: var(--primitives-space-20);
}

@media (max-width: 640px) {
  .messageReply {
    margin-left: 0;
  }
}

.avatarCol {
  grid-row: span 2;
}

.meta {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  flex-wrap: wrap;
  font-size: var(--primitives-font-size-80);
}

/* The action bar's menu sits in this corner on a phone (MessageActionBar). */
@media (pointer: coarse), (max-width: 640px) {
  .message:has(:global(.wg-message-actions-extra)) .meta {
    padding-inline-end: var(--primitives-space-32);
  }
}

.author {
  font-weight: var(--primitives-font-weight-body-bold);
}

.time {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-70);
}

.body {
  /* Reading measure: prose stops at NLDD's 720px even when the card is wider. */
  max-width: var(--reading-measure);
  /* Inherited, so it reaches the li and code that the reset only gives to p. */
  overflow-wrap: break-word;
}

.attachments {
  display: flex;
  flex-wrap: wrap;
  gap: var(--primitives-space-8);
  margin-top: var(--primitives-space-4);
  /* What AttachmentPreview lifts still passes under the bar of the page. */
  isolation: isolate;
}

.reactionBarWrap {
  margin-top: var(--primitives-space-8);
}

.thumb {
  max-width: 160px;
  max-height: 120px;
  border-radius: var(--primitives-corner-radius-xs);
  border: 1px solid var(--semantics-dividers-color);
  object-fit: cover;
  display: block;
}

.thumbButton {
  cursor: zoom-in;
  display: inline-flex;
  border-radius: var(--primitives-corner-radius-xs);
}

.files {
  flex-basis: 100%;
}

/* A phone has no width for a column of avatars: the text goes under it, from
   the edge of the page. The saved message keeps its frame, hung outside the text. */
@media (max-width: 640px) {
  .message {
    padding-inline: 0;
    border-inline-width: 0;
  }

  .messageSaved {
    margin-inline: calc(-1 * var(--primitives-space-8));
    border-inline-width: 1px;
    padding-inline: calc(var(--primitives-space-8) - 1px);
  }

  /* Flex: as text the avatar stands on a baseline, and the row is higher than it. */
  .avatarCol {
    display: flex;
    grid-row: auto;
  }

  .content {
    grid-column: 1 / -1;
  }
}
</style>
