<!-- One rendered Mattermost message: avatar, meta, body, attachments, reactions. -->
<script setup lang="ts">
import { renderSafeMarkdown } from '../../lib/markdown';
import type { MentionMap } from '../../lib/mentions';
import type { Reactor, ThreadAttachment, ThreadMessage } from '../../types/api';
import { attachmentKind } from '../attachments/AttachmentPreview.vue';
import ReactionBar from '../composer/ReactionBar.vue';

const props = defineProps<{
  msg: ThreadMessage;
  cardId: string;
  accountId: string | null;
  mentions: MentionMap;
  currentUser: Reactor | null;
  indented?: boolean;
}>();

const emit = defineEmits<{ openImage: [src: string, alt: string] }>();

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');
}

function formatPosted(postedAt: string): string {
  return new Date(postedAt).toLocaleString('nl-NL', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function authorName(): string {
  return props.msg.author_display_name || props.msg.author_username || 'onbekend';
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
</script>

<template>
  <li
    :class="[$style.message, msg.is_saved ? $style.messageSaved : '', indented ? $style.messageReply : '']"
    :data-post-id="msg.post_id"
    :data-saved="msg.is_saved ? 'true' : undefined"
    :data-indented="indented ? 'true' : undefined"
    :aria-current="msg.is_saved ? 'true' : undefined"
  >
    <div :class="$style.avatarCol">
      <nldd-avatar
        size="32"
        :src="msg.author_id && accountId
          ? `/api/mm/avatar/${msg.author_id}?v=${msg.author_avatar_version ?? ''}&account_id=${accountId}`
          : undefined"
        :name="authorName()"
        :initials="initials(authorName())"
        decorative
      />
    </div>

    <div :class="$style.meta">
      <span :class="$style.author">{{ authorName() }}</span>
      <span :class="$style.time">{{ formatPosted(msg.posted_at) }}</span>
    </div>

    <div>
      <div
        :class="[$style.body, 'wg-prose']"
        v-html="renderSafeMarkdown(msg.message, mentions, accountId)"
      />
      <div v-if="(msg.attachments ?? []).length > 0" :class="$style.attachments">
        <button
          v-for="att in images()"
          :key="att.id"
          type="button"
          :class="$style.thumbButton"
          :aria-label="`Afbeelding ${att.name || 'bijlage'} vergroten`"
          @click.prevent.stop="emit('openImage', fileUrl(att.id), att.name || 'bijlage')"
        >
          <img :class="$style.thumb" :src="fileUrl(att.id)" :alt="att.name || 'bijlage'" loading="lazy" />
        </button>
        <a
          v-for="att in files()"
          :key="att.id"
          :href="fileUrl(att.id)"
          target="_blank"
          rel="noopener noreferrer"
          :class="$style.fileChip"
        >
          <nldd-icon name="file-text" size="16" aria-hidden="true" />
          <span>{{ att.name || 'bijlage' }}</span>
        </a>
      </div>
      <div :class="$style.reactionBarWrap">
        <ReactionBar
          :card-id="cardId"
          :post-id="msg.post_id"
          :reactions="msg.reactions ?? []"
          :account-id="accountId"
          :current-user="currentUser"
        />
      </div>
    </div>
  </li>
</template>

<style module>
.message {
  display: grid;
  grid-template-columns: 32px 1fr;
  gap: var(--primitives-space-8) var(--primitives-space-12);
  padding: var(--primitives-space-12);
  border-radius: var(--primitives-corner-radius-sm);
  background: var(--semantics-surfaces-base-background-color);
  border: 1px solid transparent;
  /* Not inherited here: nldd-window's shadow root is a real <dialog>, so the UA's
     color: CanvasText cuts the document colour off above this row. */
  color: var(--semantics-content-color);
}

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

.fileChip {
  display: inline-flex;
  align-items: center;
  gap: var(--primitives-space-4);
  padding: var(--primitives-space-2) var(--primitives-space-8);
  background: var(--semantics-surfaces-tinted-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-xs);
  font-size: var(--primitives-font-size-70);
}
.fileChip:hover {
  border-color: var(--semantics-links-color);
}
</style>
