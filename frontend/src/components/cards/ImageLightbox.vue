<!--
  Full-screen image lightbox overlay. Rendered above the card-detail modal
  (z-index 200 > 100). Escape closes the lightbox only (stopImmediatePropagation
  prevents the underlying modal from also closing).

  Optional carousel UI: when `position.total > 1` AND the matching
  onPrev/onNext handler is supplied, the corresponding nav button and the
  counter render, and ArrowLeft/ArrowRight keys are bound. Single-image
  call-sites omit position+handlers and get the original behavior.
-->
<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';

import { useScrollLock } from '../../composables/useScrollLock';

const props = defineProps<{
  src: string;
  alt?: string;
  position?: { index: number; total: number };
  onPrev?: () => void;
  onNext?: () => void;
  onClose: () => void;
}>();

const closeRef = ref<HTMLButtonElement | null>(null);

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
});

onUnmounted(() => {
  document.removeEventListener('keydown', onKey, true);
});
</script>

<template>
  <div
    :class="$style.overlay"
    role="dialog"
    aria-modal="true"
    aria-label="Afbeeldingsvoorvertoning"
    @click="onClose"
  >
    <button
      v-if="onPrev && position && position.total > 1"
      type="button"
      :class="[$style.navBtn, $style.prevBtn]"
      aria-label="Vorige afbeelding"
      @click.stop="onPrev"
    >
      <nldd-icon name="chevron-left-small" size="xl" aria-hidden="true" />
    </button>
    <button
      v-if="onNext && position && position.total > 1"
      type="button"
      :class="[$style.navBtn, $style.nextBtn]"
      aria-label="Volgende afbeelding"
      @click.stop="onNext"
    >
      <nldd-icon name="chevron-right-small" size="xl" aria-hidden="true" />
    </button>
    <div :class="$style.topRight" @click.stop>
      <span
        v-if="position && position.total > 1"
        :class="$style.counter"
        aria-live="polite"
      >
        {{ position.index + 1 }} / {{ position.total }}
      </span>
      <button
        ref="closeRef"
        type="button"
        :class="$style.close"
        aria-label="Sluiten"
        @click="onClose"
      >
        <nldd-icon name="dismiss" size="xl" />
      </button>
    </div>
    <img
      :class="$style.image"
      :src="src"
      :alt="alt || ''"
      @click.stop
    />
  </div>
</template>

<style module>
/* z-index:200 - above the card-detail modal (100). */
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.85);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-4);
  z-index: 200;
  animation: fadeIn 0.12s ease-out;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

.image {
  max-width: 95vw;
  max-height: 95vh;
  object-fit: contain;
  border-radius: var(--radius-sm);
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
  cursor: default;
}

.topRight {
  position: absolute;
  top: var(--space-3);
  right: var(--space-3);
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.close {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: none;
  background: rgba(255, 255, 255, 0.15);
  color: white;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background var(--transition-fast);
}
.close:hover {
  background: rgba(255, 255, 255, 0.3);
}
.close:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}

.navBtn {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 48px;
  height: 48px;
  border-radius: 50%;
  border: none;
  background: rgba(255, 255, 255, 0.15);
  color: white;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background var(--transition-fast);
}
.navBtn:hover {
  background: rgba(255, 255, 255, 0.3);
}
.navBtn:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}
.prevBtn { left: var(--space-3); }
.nextBtn { right: var(--space-3); }

.counter {
  color: white;
  font-size: var(--text-sm);
  background: rgba(0, 0, 0, 0.45);
  padding: 6px 12px;
  border-radius: 999px;
}
</style>
