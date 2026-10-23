<!--
  Shared attachment-preview block, used by CardRow and QueuedRow. Images render
  as a thumbnail row (click -> parent lightbox via onOpenImages); non-image
  attachments render as a grid of file-cards whose click opens an in-page
  preview (video/pdf/text), the sandboxed HTML preview, else downloads. Each
  card also has an explicit download button. The previews are self-contained
  here and Teleported to the open modal (else <body>) so they escape any
  ancestor transform/stacking context.
-->
<script lang="ts">
import type { CardAttachment } from '../../types/api';
import type { LightboxImage } from '../../composables/useImageLightbox';

export type { LightboxImage };
export { MAX_VISIBLE_ATTACHMENTS } from './attachmentLimits';
import { MAX_VISIBLE_ATTACHMENTS } from './attachmentLimits';
import { textPreviewKind } from './textPreview';

export type AttachmentKind = 'image' | 'video' | 'html' | 'pdf' | 'markdown' | 'text' | 'other';

/** Icon per attachment kind. `image` is unreachable in practice - images go to
 *  the thumbnail row, never to the file-card grid - but the map stays total.
 *
 *  `text` gets the code-block glyph rather than a second document glyph: the
 *  registry has no PDF-specific icon, so `file-text` stays with PDF, and what
 *  clicking a text card opens really is a code view. */
export const ATTACHMENT_ICON: Record<AttachmentKind, string> = {
  image: 'photo',
  video: 'play',
  html: 'code',
  pdf: 'file-text',
  markdown: 'markdown',
  text: 'code-block',
  other: 'file',
};

export function attachmentKind(att: CardAttachment): AttachmentKind {
  const mime = (att.mime_type || '').toLowerCase();
  if (att.kind === 'image' || mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime === 'text/html' || /\.html?$/i.test(att.name || '')) return 'html';
  if (att.kind === 'pdf' || mime === 'application/pdf') return 'pdf';
  return textPreviewKind(att) ?? 'other';
}
</script>

<script setup lang="ts">
import { computed, ref } from 'vue';

import { overlayHost } from '../../stores/overlayHost';
import { formatFileSize } from '../cards/cardViewUtils';
import ImageLightbox from '../cards/ImageLightbox.vue';
import HtmlPreviewModal from './HtmlPreviewModal.vue';
import PdfPreviewModal from './PdfPreviewModal.vue';
import TextPreviewModal from './TextPreviewModal.vue';
import { codeViewerLanguage } from './textPreview';

const props = defineProps<{
  attachments?: CardAttachment[];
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

function fileUrl(id: string, opts?: { download?: boolean }): string {
  const base = `/api/mm/file/${id}?account_id=${props.accountId ?? ''}`;
  return opts?.download ? `${base}&disposition=attachment` : base;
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

const TYPE_LABELS: Partial<Record<AttachmentKind, string>> = {
  video: 'Video',
  html: 'HTML',
  pdf: 'PDF',
  markdown: 'Markdown',
  text: 'Tekst',
};

function fileTypeLabel(att: CardAttachment): string {
  return TYPE_LABELS[attachmentKind(att)] ?? 'Bestand';
}

function downloadFile(att: CardAttachment) {
  const a = document.createElement('a');
  a.href = fileUrl(att.id, { download: true });
  a.download = att.name || 'bijlage';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

type Viewer = { mode: 'video' | 'html' | 'pdf' | 'text'; att: CardAttachment } | null;
const viewer = ref<Viewer>(null);

// Frozen at open time, not `overlayHost` directly: the text preview goes
// through Modal.vue, which pushes its own window onto that stack - a live
// binding would retarget the Teleport at the element it just mounted, i.e.
// insert a node into itself.
const teleportTarget = ref<HTMLElement | 'body'>('body');
function openViewer(mode: NonNullable<Viewer>['mode'], att: CardAttachment) {
  teleportTarget.value = overlayHost.value;
  viewer.value = { mode, att };
}
function closeViewer() {
  viewer.value = null;
}

function onCardClick(att: CardAttachment) {
  switch (attachmentKind(att)) {
    case 'video':
      openViewer('video', att);
      break;
    case 'html':
      openViewer('html', att);
      break;
    case 'pdf':
      openViewer('pdf', att);
      break;
    case 'markdown':
    case 'text':
      openViewer('text', att);
      break;
    default:
      downloadFile(att);
  }
}

function cardActionHint(att: CardAttachment): string {
  const name = att.name || 'bijlage';
  switch (attachmentKind(att)) {
    case 'video':
      return `${name} afspelen`;
    case 'html':
    case 'markdown':
    case 'text':
      return `${name} previewen`;
    case 'pdf':
      return `${name} openen`;
    default:
      return `${name} downloaden`;
  }
}
</script>

<template>
  <div
    v-if="hasContent"
    :class="$props.class"
  >
    <div
      v-if="visibleImages.length > 0"
      :class="$style.attachmentRow"
    >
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
          >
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
        >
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

    <div
      v-if="visibleFiles.length > 0"
      :class="$style.fileCardGrid"
    >
      <div
        v-for="att in visibleFiles"
        :key="att.id"
        :class="$style.fileCard"
      >
        <button
          type="button"
          :class="$style.fileCardMain"
          :aria-label="cardActionHint(att)"
          @click.stop="onCardClick(att)"
        >
          <span :class="[$style.fileIcon, $style[`kind_${attachmentKind(att)}`]]">
            <nldd-icon
              :icon="ATTACHMENT_ICON[attachmentKind(att)]"
              size="16"
              aria-hidden="true"
            />
          </span>
          <span :class="$style.fileText">
            <span :class="$style.fileName">{{ att.name || 'bijlage' }}</span>
            <span :class="$style.fileSub">
              {{ fileTypeLabel(att) }}<template v-if="formatFileSize(att.size)"> &middot; {{ formatFileSize(att.size) }}</template>
            </span>
          </span>
        </button>
        <nldd-tooltip text="Downloaden">
          <a
            :class="$style.fileCardDownload"
            :href="fileUrl(att.id, { download: true })"
            download
            :aria-label="`${att.name || 'bijlage'} downloaden`"
            @click.stop
          >
            <nldd-icon
              icon="download"
              size="16"
              aria-hidden="true"
            />
          </a>
        </nldd-tooltip>
      </div>
      <span
        v-if="hiddenFileCount > 0"
        :class="[$style.fileCard, $style.moreCard]"
      >
        +{{ hiddenFileCount }}
      </span>
    </div>

    <Teleport :to="teleportTarget">
      <ImageLightbox
        v-if="viewer?.mode === 'video'"
        kind="video"
        :src="fileUrl(viewer.att.id)"
        :download-href="fileUrl(viewer.att.id, { download: true })"
        :on-close="closeViewer"
      />
      <HtmlPreviewModal
        v-else-if="viewer?.mode === 'html'"
        :file-id="viewer.att.id"
        :account-id="accountId"
        :filename="viewer.att.name"
        :on-close="closeViewer"
      />
      <PdfPreviewModal
        v-else-if="viewer?.mode === 'pdf'"
        :file-id="viewer.att.id"
        :account-id="accountId"
        :filename="viewer.att.name"
        :on-close="closeViewer"
      />
      <TextPreviewModal
        v-else-if="viewer?.mode === 'text'"
        :file-id="viewer.att.id"
        :account-id="accountId"
        :filename="viewer.att.name"
        :kind="attachmentKind(viewer.att) === 'markdown' ? 'markdown' : 'text'"
        :language="codeViewerLanguage(viewer.att)"
        :size="viewer.att.size"
        :on-close="closeViewer"
      />
    </Teleport>
  </div>
</template>

<style module>
.attachmentRow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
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

.moreButton {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border: 0;
  height: 80px;
  min-width: 56px;
  padding: 0 var(--primitives-space-12);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--primitives-corner-radius-xs);
  font-size: var(--primitives-font-size-80);
  font-weight: var(--primitives-font-weight-body-bold);
  color: var(--semantics-content-secondary-color);
}
.moreButton:hover {
  background: var(--semantics-surfaces-tinted-background-color);
}

.attachmentThumb {
  height: 80px;
  max-width: 100%;
  object-fit: cover;
  border-radius: var(--primitives-corner-radius-xs);
  border: 1px solid var(--semantics-dividers-color);
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

.attachmentMore {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-secondary-color);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 2px 8px;
  border-radius: var(--primitives-corner-radius-xs);
  font-weight: var(--primitives-font-weight-body-bold);
}

.fileCardGrid {
  display: grid;
  /* Equal-width columns across every row; min() guards against overflow when
     the container is narrower than a single track. */
  grid-template-columns: repeat(auto-fill, minmax(min(240px, 100%), 1fr));
  gap: var(--primitives-space-8);
}
.attachmentRow + .fileCardGrid {
  margin-top: var(--primitives-space-8);
}

.fileCard {
  position: relative;
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-xs);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  overflow: hidden;
}

.fileCardMain {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  width: 100%;
  /* room for the corner download button */
  padding: var(--primitives-space-8) 40px var(--primitives-space-8) var(--primitives-space-8);
  border: 0;
  background: transparent;
  cursor: pointer;
  text-align: left;
  color: var(--semantics-content-color);
}
.fileCard:hover {
  border-color: var(--semantics-links-color);
}
.fileCard:hover .fileCardMain {
  background: var(--semantics-surfaces-tinted-background-color);
}

.fileIcon {
  flex: 0 0 auto;
  width: 40px;
  height: 40px;
  border-radius: var(--primitives-corner-radius-xs);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--semantics-surfaces-base-background-color, white);
  color: var(--semantics-content-secondary-color);
}
.kind_video { color: var(--semantics-links-color); }
.kind_html { color: var(--semantics-buttons-critical-tinted-content-color, #b3261e); }

.fileText {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.fileName {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--primitives-font-weight-body-bold);
  color: var(--semantics-content-color);
}
.fileSub {
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
}

.fileCardDownload {
  position: absolute;
  top: 50%;
  right: var(--primitives-space-8);
  transform: translateY(-50%);
  width: 30px;
  height: 30px;
  border-radius: var(--primitives-corner-radius-xs);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--semantics-content-secondary-color);
  text-decoration: none;
}
.fileCardDownload:hover {
  background: var(--semantics-surfaces-base-background-color, white);
  color: var(--semantics-content-color);
}

.moreCard {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 56px;
  flex: 0 0 auto;
  padding: var(--primitives-space-8) var(--primitives-space-12);
  font-weight: var(--primitives-font-weight-body-bold);
  color: var(--semantics-content-secondary-color);
}
</style>
