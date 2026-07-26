<!--
  Thread view: shows a list of messages in a thread, each with avatar, meta, body, attachments, reactions.
  Auto-scrolls to the saved message on first load.
-->
<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';

import { useThread } from '../../api/hooks';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { useMentionPopover } from '../../composables/useMentionPopover';
import { useMessageMentions } from '../../composables/useMessageMentions';
import { renderSafeMarkdown } from '../../lib/markdown';
import type { MmScheme } from '../../lib/mmLinks';
import type { MattermostAttachment, ThreadMessage } from '../../types/api';
import { attachmentKind } from '../attachments/AttachmentPreview.vue';
import ImageLightbox from './ImageLightbox.vue';
import MentionProfilePopover from './MentionProfilePopover.vue';
import ReactionBar from '../composer/ReactionBar.vue';

const props = defineProps<{
  cardId: string;
  accountId: string | null;
  channelId?: string;
  permalink?: string | null;
  scheme?: MmScheme;
  /** Supplied for the tour's demo card, which has no thread to fetch. */
  messages?: ThreadMessage[];
}>();

const { data, isLoading, isError, refetch } = useThread(props.cardId, !props.messages);
const { isOpen, currentImage, openImage, close } = useImageLightbox();

const messages = computed(() => props.messages ?? data.value?.messages ?? []);
const failed = computed(() => !props.messages && (isError.value || !data.value));

const mentions = useMessageMentions({
  cardId: () => props.cardId,
  channelId: () => props.channelId ?? null,
  texts: () => messages.value.map((m) => m.message),
  permalink: () => props.permalink ?? null,
  scheme: () => props.scheme ?? 'https',
});
const {
  popover: mentionPopover,
  bind: bindMentions,
  close: closeMentionPopover,
} = useMentionPopover(() => mentions.value);

const savedRef = ref<HTMLElement | null>(null);
let hasScrolled = false;

// Auto-scroll only once per fetch cycle - once the saved message is in
// view we don't want a re-render to recenter it.
watch(data, async () => {
  if (hasScrolled) return;
  await nextTick();
  if (savedRef.value) {
    savedRef.value.scrollIntoView({ block: 'center', behavior: 'auto' });
    hasScrolled = true;
  }
});

function handleRetry(): void {
  hasScrolled = false;
  refetch();
}

// Per-author error-tracking for avatar fallback. Reactive Set: when an
// <img> @error fires, we add the author_id and the v-if flips to the
// initials-fallback. Strict CSP forbids DOM-mutation via `img.style.display`,
// hence the reactive approach.
const avatarErrors = reactive(new Set<string>());
function markAvatarError(authorId: string): void {
  avatarErrors.add(authorId);
}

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
</script>

<template>
  <div :class="$style.container">
    <!-- Spinner is decorative; the text stays in role=status for the announcement. -->
    <div v-if="isLoading && !messages.length" :class="$style.status" role="status">
      <nldd-activity-indicator size="20" aria-hidden="true" />
      Thread laden...
    </div>

    <!-- Error -->
    <div v-else-if="failed" :class="$style.errorBox" role="alert">
      <span>Thread niet beschikbaar.</span>
      <button type="button" :class="$style.retryBtn" @click="handleRetry">
        Opnieuw proberen
      </button>
    </div>

    <!-- Thread -->
    <template v-else>
      <div :ref="bindMentions" :class="$style.scroll" role="group" aria-label="Thread-berichten">
        <ol :class="$style.list" role="list">
          <template v-for="msg in messages" :key="msg.post_id">
          <li
            :ref="(el) => { if (msg.is_saved) savedRef = el as HTMLElement | null; }"
            :class="[
              $style.message,
              msg.is_saved ? $style.messageSaved : '',
              msg.is_root ? '' : $style.messageReply,
            ]"
            :aria-current="msg.is_saved ? 'true' : undefined"
          >
            <div :class="$style.avatarCol">
              <!-- Avatar with fallback - falls back to initials on load error -->
              <img
                v-if="msg.author_id && accountId && !avatarErrors.has(msg.author_id)"
                :class="$style.avatarImg"
                :src="`/api/mm/avatar/${msg.author_id}?v=${msg.author_avatar_version ?? ''}&account_id=${accountId}`"
                alt=""
                loading="lazy"
                @error="markAvatarError(msg.author_id)"
              />
              <span v-else :class="$style.avatarFallback" aria-hidden="true">
                {{ initials(msg.author_display_name || msg.author_username || 'onbekend') }}
              </span>
            </div>

            <div :class="$style.meta">
              <span :class="$style.author">
                {{ msg.author_display_name || msg.author_username || 'onbekend' }}
              </span>
              <span :class="$style.time">{{ formatPosted(msg.posted_at) }}</span>
              <span v-if="msg.is_saved" :class="[$style.badge, $style.badgeSaved]">bewaard</span>
            </div>

            <div>
              <div
                :class="$style.body"
                v-html="renderSafeMarkdown(msg.message, mentions, accountId)"
              />
              <!-- Attachments -->
              <div
                v-if="(msg.attachments ?? []).length > 0"
                :class="$style.attachments"
              >
                <!-- Images -->
                <button
                  v-for="att in (msg.attachments ?? []).filter((a: MattermostAttachment) => attachmentKind(a) === 'image')"
                  :key="att.id"
                  type="button"
                  :class="$style.thumbButton"
                  :aria-label="`Afbeelding ${att.name || 'bijlage'} vergroten`"
                  :title="att.name || 'bijlage vergroten'"
                  @click.prevent.stop="openImage(`/api/mm/file/${att.id}?account_id=${accountId ?? ''}`, att.name || 'bijlage')"
                >
                  <img
                    :class="$style.thumb"
                    :src="`/api/mm/file/${att.id}?account_id=${accountId ?? ''}`"
                    :alt="att.name || 'bijlage'"
                    loading="lazy"
                  />
                </button>
                <!-- Non-image files -->
                <a
                  v-for="att in (msg.attachments ?? []).filter((a: MattermostAttachment) => attachmentKind(a) !== 'image')"
                  :key="att.id"
                  :href="`/api/mm/file/${att.id}?account_id=${accountId ?? ''}`"
                  target="_blank"
                  rel="noopener noreferrer"
                  :class="$style.fileChip"
                  :title="att.name || 'bijlage openen'"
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
                  :current-user="data?.current_user ?? null"
                />
              </div>
            </div>
          </li>
          <li
            v-if="msg.is_root && messages.length > 1"
            :class="$style.threadDivider"
            aria-hidden="true"
          />
          </template>
        </ol>
      </div>

      <!-- Lightbox -->
      <ImageLightbox
        v-if="isOpen && currentImage"
        :src="currentImage.src"
        :alt="currentImage.alt"
        :on-close="close"
      />
    </template>

    <MentionProfilePopover
      v-if="mentionPopover"
      :user="mentionPopover.user"
      :account-id="accountId"
      :anchor="mentionPopover.anchor"
      @close="closeMentionPopover"
    />
  </div>
</template>

<style module>
.container {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.scroll {
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-md);
  background: var(--semantics-surfaces-base-background-color);
  padding: var(--space-3);
}

.list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.message {
  display: grid;
  grid-template-columns: 32px 1fr;
  gap: var(--space-2) var(--space-3);
  padding: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--semantics-surfaces-base-background-color);
  border: 1px solid transparent;
}

.messageSaved {
  background: var(--semantics-surfaces-tinted-background-color);
  border-color: var(--semantics-links-color);
  box-shadow: 0 0 0 1px var(--semantics-links-color) inset;
}

.threadDivider {
  height: 1px;
  margin: 0;
  padding: 0;
  list-style: none;
  background: var(--semantics-dividers-color);
}

.messageReply {
  margin-left: var(--space-5);
}

@media (max-width: 640px) {
  .messageReply {
    margin-left: 0;
  }
}

.avatarCol {
  grid-row: span 2;
}

.avatarImg {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  object-fit: cover;
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

.avatarFallback {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-secondary-color);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--primitives-font-size-70);
  font-weight: var(--font-weight-semibold);
}

.meta {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  font-size: var(--primitives-font-size-80);
}

.author {
  font-weight: var(--font-weight-semibold);
  color: var(--semantics-content-color);
}

.time {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-70);
}

.badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  font-size: var(--primitives-font-size-70);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-secondary-color);
}

.badgeSaved {
  background: var(--semantics-links-color);
  color: var(--semantics-surfaces-base-background-color);
}

.body {
  /* Reading measure: prose stops at NLDD's 720px even when the card is wider. */
  max-width: var(--reading-measure);
  line-height: var(--primitives-line-height-snug);
  color: var(--semantics-content-color);
  word-wrap: break-word;
}

.body :global(p) { margin: 0 0 var(--space-2) 0; }
.body :global(p:last-child) { margin-bottom: 0; }
.body :global(strong) { font-weight: var(--font-weight-bold); }
.body :global(em) { font-style: italic; }
/* Calm heading scale (matches the composer editor): H1 modest, H5/H6 not below
   body size. */
.body :global(h1), .body :global(h2), .body :global(h3),
.body :global(h4), .body :global(h5), .body :global(h6) {
  font-weight: var(--font-weight-bold);
  line-height: 1.25;
  margin: 0.5rem 0 0.25rem;
}
.body :global(h1) { font-size: 1.5em; }
.body :global(h2) { font-size: 1.3em; }
.body :global(h3) { font-size: 1.15em; }
.body :global(h4) { font-size: 1.05em; }
.body :global(h5) { font-size: 1em; }
.body :global(h6) { font-size: 1em; color: var(--semantics-content-secondary-color); }
.body :global(code) {
  font-family: var(--font-mono);
  font-size: 0.9em;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 1px 4px;
  border-radius: var(--radius-sm);
}
.body :global(pre) {
  font-family: var(--font-mono);
  padding: var(--space-2);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-radius: var(--radius-sm);
  overflow-x: auto;
}
.body :global(a) {
  color: var(--semantics-links-color);
  text-decoration: underline;
}
.body :global(ul), .body :global(ol) {
  padding-left: var(--space-5);
  margin: 0 0 var(--space-2) 0;
}
.body :global(li:has(> input[type="checkbox"])) {
  list-style: none;
  margin-left: calc(-1 * var(--space-4));
}
.body :global(input[type="checkbox"]) {
  margin-right: var(--space-1);
  accent-color: var(--semantics-links-color);
}
.body :global(blockquote) {
  border-left: 2px solid var(--semantics-dividers-color);
  padding-left: var(--space-2);
  color: var(--semantics-content-secondary-color);
  margin: 0 0 var(--space-2) 0;
}
.body :global(blockquote:last-child) { margin-bottom: 0; }

.attachments {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-1);
}

.reactionBarWrap {
  margin-top: var(--space-2);
}

.thumb {
  max-width: 160px;
  max-height: 120px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--semantics-dividers-color);
  object-fit: cover;
  display: block;
}

.thumbButton {
  background: transparent;
  border: 0;
  padding: 0;
  cursor: zoom-in;
  display: inline-flex;
  border-radius: var(--radius-sm);
}

.fileChip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  background: var(--semantics-surfaces-tinted-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-sm);
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-color);
  text-decoration: none;
}
.fileChip:hover {
  border-color: var(--semantics-links-color);
}

.status {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-3);
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
}

.errorBox {
  padding: var(--space-3);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-md);
  background: var(--semantics-surfaces-tinted-background-color);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.retryBtn {
  align-self: flex-start;
  padding: 4px 12px;
  background: var(--semantics-surfaces-base-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-sm);
  cursor: pointer;
  color: var(--semantics-content-color);
}
.retryBtn:hover {
  border-color: var(--semantics-links-color);
}
</style>
