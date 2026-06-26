<!--
  Shared attachment-preview block. Used by CardView (Inbox + reading-list
  rows) and QueuedRow (scheduled-post list) so the visual is identical.

  Renders ALL image thumbs and ALL file chips up to MAX_VISIBLE_ATTACHMENTS
  per group. Beyond the threshold, shows MAX-1 items + a "+N"-chip. The
  image "+N"-chip is a button that opens the lightbox at the first hidden
  image (so the user can browse the rest via prev/next). The file "+N"-chip
  is visual-only.

  Non-image links open the file in a new tab via /api/mm/file/{id} so the
  backend's MM-proxy serves the bytes (and applies token auth).
-->
<script lang="ts">
import type { MattermostAttachment } from '../../types/api';
import type { LightboxImage } from '../../composables/useImageLightbox';

export type { LightboxImage };
export { MAX_VISIBLE_ATTACHMENTS } from './attachmentLimits';
import { MAX_VISIBLE_ATTACHMENTS } from './attachmentLimits';

export function attachmentKind(att: MattermostAttachment): 'image' | 'pdf' | 'other' {
  if (att.kind === 'image' || att.kind === 'pdf') return att.kind;
  const mime = (att.mime_type || '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  return 'other';
}
</script>

<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  attachments?: MattermostAttachment[];
  // Required by the /api/mm/file proxy for per-MM-server isolation; without
  // it the request 422s and the thumbnail/download is blank.
  accountId?: string | null;
  onOpenImages?: (images: LightboxImage[], startIndex: number) => void;
  class?: string;
}>();

const list = computed(() => props.attachments ?? []);
const images = computed(() => list.value.filter((a) => attachmentKind(a) === 'image'));
const nonImages = computed(() => list.value.filter((a) => attachmentKind(a) !== 'image'));
const hasContent = computed(() => images.value.length > 0 || nonImages.value.length > 0);

function fileUrl(id: string): string {
  return `/api/mm/file/${id}?account_id=${props.accountId ?? ''}`;
}

const allImagesAsLightbox = computed<LightboxImage[]>(() =>
  images.value.map((img) => ({
    src: fileUrl(img.id),
    alt: img.name || 'bijlage',
  })),
);

const visibleImages = computed(() =>
  images.value.length > MAX_VISIBLE_ATTACHMENTS
    ? images.value.slice(0, MAX_VISIBLE_ATTACHMENTS - 1)
    : images.value,
);
const hiddenImageCount = computed(() => images.value.length - visibleImages.value.length);

const visibleFiles = computed(() =>
  nonImages.value.length > MAX_VISIBLE_ATTACHMENTS
    ? nonImages.value.slice(0, MAX_VISIBLE_ATTACHMENTS - 1)
    : nonImages.value,
);
const hiddenFileCount = computed(() => nonImages.value.length - visibleFiles.value.length);

function openAtIndex(index: number, e: MouseEvent) {
  e.preventDefault();
  e.stopPropagation();
  props.onOpenImages?.(allImagesAsLightbox.value, index);
}
</script>

<template>
  <div v-if="hasContent" :class="$props.class">
    <div v-if="visibleImages.length > 0" :class="$style.attachmentRow">
      <template v-if="onOpenImages">
        <button
          v-for="(img, i) in visibleImages"
          :key="img.id"
          type="button"
          :class="$style.thumbButton"
          :aria-label="`Afbeelding ${img.name || 'bijlage'} vergroten`"
          @click="(e) => openAtIndex(i, e)"
        >
          <img
            :class="$style.attachmentThumb"
            :src="fileUrl(img.id)"
            :alt="img.name || 'bijlage'"
            loading="lazy"
          />
        </button>
      </template>
      <template v-else>
        <img
          v-for="img in visibleImages"
          :key="img.id"
          :class="$style.attachmentThumb"
          :src="fileUrl(img.id)"
          :alt="img.name || 'bijlage'"
          loading="lazy"
        />
      </template>
      <button
        v-if="hiddenImageCount > 0 && onOpenImages"
        type="button"
        :class="[$style.attachmentMore, $style.moreButton]"
        :aria-label="`${hiddenImageCount} verborgen afbeeldingen tonen`"
        @click="(e) => openAtIndex(visibleImages.length, e)"
      >
        +{{ hiddenImageCount }}
      </button>
      <span
        v-else-if="hiddenImageCount > 0"
        :class="$style.attachmentMore"
      >
        +{{ hiddenImageCount }}
      </span>
    </div>
    <div v-if="visibleFiles.length > 0" :class="$style.fileChipRow">
      <a
        v-for="att in visibleFiles"
        :key="att.id"
        :href="fileUrl(att.id)"
        target="_blank"
        rel="noopener noreferrer"
        :class="$style.fileChip"
        :title="att.name || 'bijlage openen'"
        @click.stop
      >
        <nldd-icon name="file-text" size="xs" aria-hidden="true" />
        <span :class="$style.fileChipName">{{ att.name || 'bijlage' }}</span>
      </a>
      <span v-if="hiddenFileCount > 0" :class="$style.attachmentMore">
        +{{ hiddenFileCount }}
      </span>
    </div>
  </div>
</template>

<style module>
.attachmentRow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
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

.moreButton {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border: 0;
  cursor: pointer;
  height: 80px;
  min-width: 56px;
  padding: 0 var(--space-3);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-sm);
  font-size: var(--text-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--semantics-content-secondary-color);
}
.moreButton:hover {
  background: var(--semantics-surfaces-tinted-background-color);
}

.attachmentThumb {
  height: 80px;
  max-width: 100%;
  object-fit: cover;
  border-radius: var(--radius-sm);
  border: 1px solid var(--semantics-dividers-color);
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

.attachmentMore {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--text-xs);
  color: var(--semantics-content-secondary-color);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  font-weight: var(--font-weight-semibold);
}

.fileChipRow {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

/* When both image-row and file-row are present, add breathing room. */
.attachmentRow + .fileChipRow {
  margin-top: var(--space-2);
}

.fileChip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 8px;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-secondary-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-sm);
  font-size: var(--text-xs);
  text-decoration: none;
  line-height: 1.4;
}
.fileChip:hover {
  background: var(--semantics-surfaces-tinted-background-color);
  color: var(--semantics-content-color);
  border-color: var(--semantics-links-color);
}

.fileChipName {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 180px;
}
</style>
