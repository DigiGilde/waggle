<!--
  Shared attachment-preview block, used by CardRow and QueuedRow. Images render
  as a thumbnail row (click -> parent lightbox via onOpenImages); non-image
  attachments render as a grid of file-cards whose click opens an in-page
  preview (video/pdf/text, office documents as converted PDF), the sandboxed
  HTML preview, else downloads. Each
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
import {
  MAX_PREVIEW_SOURCE_BYTES,
  odfIcon,
  officePreviewKind,
  pdfInlineUrl,
  pdfPreviewUrl,
} from './officePreview';
import { textPreviewKind } from './textPreview';

export type AttachmentKind =
  | 'image'
  | 'video'
  | 'html'
  | 'pdf'
  | 'markdown'
  | 'text'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'other';

/** Icon per attachment kind. `image` is unreachable in practice - images go to
 *  the thumbnail row, never to the file-card grid - but the map stays total.
 *
 *  `text` gets the code-block glyph rather than a document glyph: what clicking
 *  a text card opens really is a code view. */
export const ATTACHMENT_ICON: Record<AttachmentKind, string> = {
  image: 'photo',
  video: 'play',
  html: 'code',
  pdf: 'file-pdf',
  markdown: 'file-markdown',
  text: 'code-block',
  document: 'file-text',
  spreadsheet: 'table',
  presentation: 'display',
  other: 'file',
};

export function attachmentKind(att: CardAttachment): AttachmentKind {
  const mime = (att.mime_type || '').toLowerCase();
  if (att.kind === 'image' || mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime === 'text/html' || /\.html?$/i.test(att.name || '')) return 'html';
  if (att.kind === 'pdf' || mime === 'application/pdf') return 'pdf';
  return textPreviewKind(att) ?? officePreviewKind(att) ?? 'other';
}

/** NLDD has icons of their own for the ODF formats, not for Microsoft's. */
export function attachmentIcon(att: CardAttachment): string {
  return odfIcon(att) ?? ATTACHMENT_ICON[attachmentKind(att)];
}
</script>

<script setup lang="ts">
import { computed, ref } from 'vue';

import { canEmbedPdf } from '../../lib/platform';
import { overlayHost } from '../../stores/overlayHost';
import { formatFileSize } from '../cards/cardViewUtils';
import ImageLightbox from '../cards/ImageLightbox.vue';
import HtmlPreviewModal from './HtmlPreviewModal.vue';
import OfficePreviewModal from './OfficePreviewModal.vue';
import { documentPreviewAvailable } from '../../stores/documentPreview';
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

function openAtIndex(index: number, e: Event) {
  e.preventDefault();
  e.stopPropagation();
  props.onOpenImages?.(allImagesAsLightbox.value, index);
}

// Without known dimensions a thumbnail has no width until it loads, and none
// at all when it fails to.
function thumbRatio(img: CardAttachment): string {
  return img.width && img.height ? `${img.width}/${img.height}` : '1/1';
}

const TYPE_LABELS: Partial<Record<AttachmentKind, string>> = {
  video: 'Video',
  html: 'HTML',
  pdf: 'PDF',
  markdown: 'Markdown',
  text: 'Tekst',
  document: 'Document',
  spreadsheet: 'Rekenblad',
  presentation: 'Presentatie',
};

function fileTypeLabel(att: CardAttachment): string {
  return TYPE_LABELS[attachmentKind(att)] ?? 'Bestand';
}

function fileSubLabel(att: CardAttachment): string {
  const size = formatFileSize(att.size);
  return size ? `${fileTypeLabel(att)} · ${size}` : fileTypeLabel(att);
}

const KIND_COLOR: Partial<Record<AttachmentKind, 'accent' | 'critical'>> = {
  video: 'accent',
  html: 'critical',
};

function kindColor(att: CardAttachment) {
  return KIND_COLOR[attachmentKind(att)] ?? 'secondary';
}

function downloadFile(att: CardAttachment) {
  const a = document.createElement('a');
  a.href = fileUrl(att.id, { download: true });
  a.download = att.name || 'bijlage';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

type Viewer = { mode: 'video' | 'html' | 'pdf' | 'text' | 'office'; att: CardAttachment } | null;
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

// Without an in-page frame the card opens the endpoint in a tab, which has no
// way to say a file is too large; that file downloads instead.
function officePreviews(att: CardAttachment): boolean {
  if (!documentPreviewAvailable.value) return false;
  return canEmbedPdf() || (att.size ?? 0) <= MAX_PREVIEW_SOURCE_BYTES;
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
      if (canEmbedPdf()) openViewer('pdf', att);
      else window.open(pdfInlineUrl(att.id, props.accountId, att.name), '_blank', 'noopener,noreferrer');
      break;
    case 'markdown':
    case 'text':
      openViewer('text', att);
      break;
    case 'document':
    case 'presentation':
      if (!officePreviews(att)) downloadFile(att);
      else if (canEmbedPdf()) openViewer('office', att);
      else window.open(pdfPreviewUrl(att.id, att.name || 'bijlage', props.accountId), '_blank', 'noopener,noreferrer');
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
    case 'document':
    case 'presentation':
      return officePreviews(att) ? `${name} previewen` : `${name} downloaden`;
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
    <nldd-container
      v-if="visibleImages.length > 0"
      :class="$style.thumbs"
      layout="wrap"
      gap="8"
      vertical-alignment="center"
    >
      <template v-if="onOpenImages">
        <button
          v-for="(img, i) in visibleImages"
          :key="img.id"
          type="button"
          :class="[$style.thumbButton, $style.lifted]"
          :aria-label="`Afbeelding ${img.name || 'bijlage'} vergroten`"
          @click="(e) => openAtIndex(i, e)"
        >
          <nldd-image
            :src="fileUrl(img.id)"
            :alt="img.name || 'bijlage'"
            :aspect-ratio="thumbRatio(img)"
          />
        </button>
      </template>
      <template v-else>
        <nldd-image
          v-for="img in visibleImages"
          :key="img.id"
          :src="fileUrl(img.id)"
          :alt="img.name || 'bijlage'"
          :aspect-ratio="thumbRatio(img)"
        />
      </template>
      <nldd-button
        v-if="hiddenImageCount > 0 && onOpenImages"
        :class="$style.lifted"
        :text="`+${hiddenImageCount}`"
        :accessible-label="`${hiddenImageCount} verborgen afbeeldingen tonen`"
        @click="(e: Event) => openAtIndex(visibleImages.length, e)"
      />
      <nldd-badge
        v-else-if="hiddenImageCount > 0"
        color="neutral"
        :text="`+${hiddenImageCount}`"
      />
    </nldd-container>

    <!-- max-items: past its own page size the collection hides the rest. -->
    <nldd-collection
      v-if="visibleFiles.length > 0"
      :class="[$style.files, $style.lifted]"
      item-min-width="240px"
      gap="8"
      :max-items="MAX_VISIBLE_ATTACHMENTS"
    >
      <!-- Not an nldd-card with `button`: inside QueuedRow's clickable card it
           lights up that card's focus ring and pressed shade as well. -->
      <nldd-container
        v-for="att in visibleFiles"
        :key="att.id"
        layout="row"
        gap="4"
        vertical-alignment="center"
      >
        <!-- Enter stops here: CardRow's row handler would open the card instead. -->
        <nldd-button
          :class="$style.fileMain"
          appearance="neutral-base"
          width="full"
          horizontal-alignment="left"
          single-line
          :text="att.name || 'bijlage'"
          :supporting-text="fileSubLabel(att)"
          :accessible-label="cardActionHint(att)"
          @keydown.enter.stop
          @click.stop="onCardClick(att)"
        >
          <span slot="start-icon">
            <nldd-icon
              :icon="attachmentIcon(att)"
              :color="kindColor(att)"
            />
          </span>
        </nldd-button>
        <nldd-icon-button
          icon="download"
          appearance="neutral-transparent"
          text="Downloaden"
          :accessible-label="`${att.name || 'bijlage'} downloaden`"
          :href="fileUrl(att.id, { download: true })"
          download=""
          @keydown.enter.stop
          @click.stop
        />
      </nldd-container>
      <nldd-badge
        v-if="hiddenFileCount > 0"
        slot="footer"
        color="neutral"
        :text="`+${hiddenFileCount}`"
      />
    </nldd-collection>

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
      <OfficePreviewModal
        v-else-if="viewer?.mode === 'office'"
        :file-id="viewer.att.id"
        :account-id="accountId"
        :filename="viewer.att.name"
        :size="viewer.att.size"
        :on-close="closeViewer"
      />
    </Teleport>
  </div>
</template>

<style module>
.thumbs {
  /* nldd-image's hook for a box of fixed height. */
  --context-image-height: 80px;
}

.thumbButton {
  background: transparent;
  border: 0;
  padding: 0;
  cursor: zoom-in;
  display: inline-flex;
  /* The focus ring follows the image's rounded shape. */
  border-radius: var(--semantics-controls-md-corner-radius);
}

.thumbs + .files {
  margin-top: var(--primitives-space-8);
}

.fileMain {
  flex: 1;
  min-width: 0;
}

/* Above the overlay of a clickable card around the block, such as QueuedRow. */
.lifted {
  position: relative;
  z-index: 1;
}
</style>
