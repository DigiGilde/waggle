<!--
  Full-screen media lightbox overlay (image or video). Renders into the open
  modal (overlayHost) rather than <body>: a modal <dialog> lives in the top
  layer, which no z-index in <body> can reach. Escape closes the lightbox only
  (stopImmediatePropagation prevents the underlying modal from also closing).

  Optional carousel UI: when `position.total > 1` AND the matching
  onPrev/onNext handler is supplied, the corresponding nav button and the
  counter render, and ArrowLeft/ArrowRight keys are bound. Single-item
  call-sites omit position+handlers and get the original behavior.

  kind='video' renders a <video controls> instead of an <img>; downloadHref
  adds a download button next to the close button.
-->
<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';

import { useScrollLock } from '../../composables/useScrollLock';
import { overlayHost } from '../../stores/overlayHost';

const props = defineProps<{
  src: string;
  alt?: string;
  kind?: 'image' | 'video';
  downloadHref?: string;
  position?: { index: number; total: number };
  onPrev?: () => void;
  onNext?: () => void;
  onClose: () => void;
}>();

const closeRef = ref<HTMLButtonElement | null>(null);

// Size the <video> box to the clip's own aspect ratio so the native controls
// sit right beneath the picture instead of floating below a letterboxed box.
const videoRef = ref<HTMLVideoElement | null>(null);
const videoStyle = ref<Record<string, string>>({});

function fitVideo() {
  const v = videoRef.value;
  if (!v || !v.videoWidth || !v.videoHeight) return;
  const availW = window.innerWidth * 0.95;
  const availH = window.innerHeight * 0.9;
  const ratio = v.videoWidth / v.videoHeight;
  let w = availW;
  let h = w / ratio;
  if (h > availH) {
    h = availH;
    w = h * ratio;
  }
  videoStyle.value = { width: `${Math.round(w)}px`, height: `${Math.round(h)}px` };
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    // stopImmediatePropagation: prevent the underlying card-detail modal
    // from also closing on Escape.
    e.stopImmediatePropagation();
    e.preventDefault();
    props.onClose();
    return;
  }
  // Lightbox owns arrow keys whenever it's open: even when there's no
  // carousel handler, swallow them so an underlying modal doesn't react.
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.stopImmediatePropagation();
    e.preventDefault();
    const multi = (props.position?.total ?? 0) > 1;
    if (!multi) return;
    if (e.key === 'ArrowRight') props.onNext?.();
    else props.onPrev?.();
  }
}

// Body-scroll-lock: ref-counted, so closing the lightbox keeps the lock
// while the underlying card-detail modal is still open.
useScrollLock();

onMounted(() => {
  closeRef.value?.focus();
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', fitVideo);
});

onUnmounted(() => {
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', fitVideo);
});
</script>

<template>
  <Teleport :to="overlayHost">
    <div
      :class="$style.overlay"
      role="dialog"
      aria-modal="true"
      :aria-label="kind === 'video' ? 'Videovoorvertoning' : 'Afbeeldingsvoorvertoning'"
      @click="onClose"
    >
      <button
        v-if="onPrev && position && position.total > 1"
        type="button"
        :class="[$style.navBtn, $style.prevBtn]"
        aria-label="Vorige afbeelding"
        @click.stop="onPrev"
      >
        <nldd-icon
          icon="chevron-left-small"
          size="20"
          aria-hidden="true"
        />
      </button>
      <button
        v-if="onNext && position && position.total > 1"
        type="button"
        :class="[$style.navBtn, $style.nextBtn]"
        aria-label="Volgende afbeelding"
        @click.stop="onNext"
      >
        <nldd-icon
          icon="chevron-right-small"
          size="20"
          aria-hidden="true"
        />
      </button>
      <div
        :class="$style.topRight"
        @click.stop
      >
        <span
          v-if="position && position.total > 1"
          :class="$style.counter"
          aria-live="polite"
        >
          {{ position.index + 1 }} / {{ position.total }}
        </span>
        <a
          v-if="downloadHref"
          :href="downloadHref"
          download
          :class="$style.downloadBtn"
        >
          <nldd-icon
            icon="download"
            size="16"
            aria-hidden="true"
          />
          <span>Download</span>
        </a>
        <button
          ref="closeRef"
          type="button"
          :class="$style.close"
          aria-label="Sluiten"
          @click="onClose"
        >
          <nldd-icon
            icon="dismiss"
            size="20"
          />
        </button>
      </div>
      <video
        v-if="kind === 'video'"
        ref="videoRef"
        :class="[$style.media, $style.video]"
        :src="src"
        :style="videoStyle"
        controls
        autoplay
        playsinline
        @loadedmetadata="fitVideo"
        @click.stop
      />
      <img
        v-else
        :class="[$style.media, $style.image]"
        :src="src"
        :alt="alt || ''"
        @click.stop
      >
    </div>
  </Teleport>
</template>

<style module>
/* z-index:200 - above the card-detail modal's own content. */
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.85);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--primitives-space-16);
  z-index: 200;
  animation: fadeIn 0.12s ease-out;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.media {
  max-width: 95vw;
  max-height: 95vh;
  border-radius: var(--primitives-corner-radius-xs);
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
  cursor: default;
  background: black;
}
.image {
  object-fit: contain;
}
/* width/height are set inline by fitVideo(). */
.video {
  max-width: 95vw;
  max-height: 90vh;
}

.topRight {
  position: absolute;
  top: var(--primitives-space-12);
  right: var(--primitives-space-12);
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
}

.close {
  width: 40px;
  height: 40px;
  border-radius: var(--primitives-corner-radius-xs);
  border: none;
  background: rgba(255, 255, 255, 0.15);
  color: white;
  --context-content-color: white;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default);
}
.close:hover {
  background: rgba(255, 255, 255, 0.3);
}
.close:focus-visible,
.downloadBtn:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}

.downloadBtn {
  height: 40px;
  padding: 0 16px;
  border-radius: var(--primitives-corner-radius-xs);
  background: rgba(255, 255, 255, 0.15);
  color: white;
  --context-content-color: white;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: var(--primitives-font-weight-body-bold);
  transition: background var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default);
}
.downloadBtn:hover {
  background: rgba(255, 255, 255, 0.3);
}

.navBtn {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 48px;
  height: 48px;
  border-radius: var(--primitives-corner-radius-xs);
  border: none;
  background: rgba(255, 255, 255, 0.15);
  color: white;
  --context-content-color: white;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default);
}
.navBtn:hover {
  background: rgba(255, 255, 255, 0.3);
}
.navBtn:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}
.prevBtn { left: var(--primitives-space-12); }
.nextBtn { right: var(--primitives-space-12); }

.counter {
  color: white;
  font-size: var(--primitives-font-size-80);
  background: rgba(0, 0, 0, 0.45);
  padding: 6px 12px;
  border-radius: 999px;
}
</style>
