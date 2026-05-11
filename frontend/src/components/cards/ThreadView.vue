<!--
  Thread view: shows a list of messages in a thread, each with avatar, meta, body, attachments, reactions.
  Auto-scrolls to the saved message on first load.
-->
<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';

import { useThread } from '../../api/hooks';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { renderSafeMarkdown } from '../../lib/markdown';
import type { MattermostAttachment } from '../../types/api';
import { attachmentKind } from '../attachments/AttachmentPreview.vue';
import ImageLightbox from './ImageLightbox.vue';
import ReactionBar from '../composer/ReactionBar.vue';

const props = defineProps<{ cardId: string }>();

const { data, isLoading, isError, refetch } = useThread(props.cardId, true);
const { isOpen, currentImage, openImage, close } = useImageLightbox();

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
    <!-- Loading -->
    <div v-if="isLoading" :class="$style.status" role="status">
      Thread laden...
    </div>

    <!-- Error -->
    <div v-else-if="isError || !data" :class="$style.errorBox" role="alert">
      <span>Thread niet beschikbaar.</span>
      <button type="button" :class="$style.retryBtn" @click="handleRetry">
        Opnieuw proberen
      </button>
    </div>

    <!-- Thread -->
    <template v-else>
      <div :class="$style.scroll" tabindex="0" aria-label="Thread-berichten">
        <ol :class="$style.list" role="list">
          <li
            v-for="msg in data.messages"
            :key="msg.post_id"
            :ref="(el) => { if (msg.is_saved) savedRef = el as HTMLElement | null; }"
            :class="[
              $style.message,
              msg.is_saved ? $style.messageSaved : '',
              msg.is_root ? $style.messageRoot : $style.messageReply,
            ]"
            :aria-current="msg.is_saved ? 'true' : undefined"
          >
            <div :class="$style.avatarCol">
              <!-- Avatar with fallback -->
              <template v-if="msg.author_id">
                <img
                  :class="$style.avatarImg"
                  :src="`/api/mm/avatar/${msg.author_id}`"
                  alt=""
                  loading="lazy"
                  @error="(e) => {
                    const img = e.currentTarget as HTMLImageElement;
                    img.style.display = 'none';
                    const fallback = img.nextElementSibling as HTMLElement | null;
                    if (fallback) fallback.style.display = 'inline-flex';
                  }"
                />
                <span :class="$style.avatarFallback" aria-hidden="true" hidden>
                  {{ initials(msg.author_display_name || msg.author_username || 'onbekend') }}
                </span>
              </template>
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
                v-html="renderSafeMarkdown(msg.message)"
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
                  @click.prevent.stop="openImage(`/api/mm/file/${att.id}`, att.name || 'bijlage')"
                >
                  <img
                    :class="$style.thumb"
                    :src="`/api/mm/file/${att.id}`"
                    :alt="att.name || 'bijlage'"
                    loading="lazy"
                  />
                </button>
                <!-- Non-image files -->
                <a
                  v-for="att in (msg.attachments ?? []).filter((a: MattermostAttachment) => attachmentKind(a) !== 'image')"
                  :key="att.id"
                  :href="`/api/mm/file/${att.id}`"
                  target="_blank"
                  rel="noopener noreferrer"
                  :class="$style.fileChip"
                  :title="att.name || 'bijlage openen'"
                >
                  <nldd-icon name="file-text" size="xs" aria-hidden="true" />
                  <span>{{ att.name || 'bijlage' }}</span>
                </a>
              </div>
              <div :class="$style.reactionBarWrap">
                <ReactionBar
                  :card-id="cardId"
                  :post-id="msg.post_id"
                  :reactions="msg.reactions ?? []"
                />
              </div>
            </div>
          </li>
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
  </div>
</template>

<style module>
.container {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.scroll {
  max-height: 60vh;
  overflow-y: auto;
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-md);
  background: var(--semantics-surfaces-background-color);
  /* top:0 zodat sticky-root flush pint - geen gap waar replies doorheen schemeren. */
  padding: 0 var(--space-3) var(--space-3);
}
.scroll:focus-visible {
  outline: 2px solid var(--semantics-links-color);
  outline-offset: 2px;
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
  background: var(--semantics-surfaces-background-color);
  border: 1px solid transparent;
}

.messageSaved {
  background: var(--semantics-surfaces-tinted-background-color);
  border-color: var(--semantics-links-color);
  box-shadow: 0 0 0 1px var(--semantics-links-color) inset;
}

/* Full-bleed sticky: negatieve horizontale margin compenseert de scroll-
 * container padding zodat de border-bottom tot aan de binnenrand loopt. */
.messageRoot {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--semantics-surfaces-background-color);
  border-radius: var(--radius-md) var(--radius-md) 0 0;
  border-bottom: 1px solid var(--semantics-dividers-color);
  box-shadow: 0 4px 6px -3px rgba(0, 0, 0, 0.12);
  margin-left: calc(-1 * var(--space-3) - 1px);
  margin-right: calc(-1 * var(--space-3) - 1px);
  margin-top: -1px;
  padding-left: calc(var(--space-3) * 2);
  padding-right: calc(var(--space-3) * 2);
  padding-top: calc(var(--space-3) + 1px);
}
.messageRoot.messageSaved {
  box-shadow: 0 0 0 1px var(--semantics-links-color) inset, 0 4px 6px -3px rgba(0, 0, 0, 0.15);
}

.messageReply {
  margin-left: var(--space-5);
}

/* Op mobiel: root niet pinnen (zou lange root de hele viewport laten vullen)
 * en replies niet inspringen (weinig ruimte). */
@media (max-width: 640px) {
  .messageReply { margin-left: 0; }
  .messageRoot {
    position: static;
    box-shadow: none;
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
  font-size: var(--text-xs);
  font-weight: var(--font-weight-semibold);
}

.meta {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  font-size: var(--text-sm);
}

.author {
  font-weight: var(--font-weight-semibold);
  color: var(--semantics-content-color);
}

.time {
  color: var(--semantics-content-secondary-color);
  font-size: var(--text-xs);
}

.badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  font-size: var(--text-xs);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-secondary-color);
}

.badgeSaved {
  background: var(--semantics-links-color);
  color: var(--semantics-surfaces-background-color);
}

.body {
  font-size: var(--text-base);
  line-height: var(--line-height-normal);
  color: var(--semantics-content-color);
  word-wrap: break-word;
}

.body :global(p) { margin: 0 0 var(--space-2) 0; }
.body :global(p:last-child) { margin-bottom: 0; }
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
  font-size: var(--text-xs);
  color: var(--semantics-content-color);
  text-decoration: none;
}
.fileChip:hover {
  border-color: var(--semantics-links-color);
}

.status {
  padding: var(--space-3);
  color: var(--semantics-content-secondary-color);
  font-size: var(--text-sm);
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
  background: var(--semantics-surfaces-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-sm);
  font-size: var(--text-sm);
  cursor: pointer;
  color: var(--semantics-content-color);
}
.retryBtn:hover {
  border-color: var(--semantics-links-color);
}
</style>
