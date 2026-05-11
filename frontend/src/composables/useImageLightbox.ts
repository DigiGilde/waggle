import { ref, computed, type ComputedRef } from 'vue';

export interface LightboxImage {
  src: string;
  alt?: string;
}

interface LightboxState {
  images: LightboxImage[];
  index: number;
}

export interface UseImageLightboxResult {
  isOpen: ComputedRef<boolean>;
  currentImage: ComputedRef<LightboxImage | null>;
  position: ComputedRef<{ index: number; total: number } | null>;
  openImages: (images: LightboxImage[], startIndex?: number) => void;
  openImage: (src: string, alt?: string) => void;
  next: () => void;
  prev: () => void;
  close: () => void;
}

export function useImageLightbox(): UseImageLightboxResult {
  const state = ref<LightboxState | null>(null);
  const triggerEl = ref<HTMLElement | null>(null);

  const isOpen = computed(() => state.value !== null);
  const currentImage = computed<LightboxImage | null>(() => {
    const s = state.value;
    return s ? s.images[s.index] : null;
  });
  const position = computed(() => {
    const s = state.value;
    return s ? { index: s.index, total: s.images.length } : null;
  });

  function openImages(images: LightboxImage[], startIndex = 0) {
    if (images.length === 0) return;
    // Capture trigger so we can restore focus on close.
    const active = document.activeElement;
    triggerEl.value = active instanceof HTMLElement ? active : null;
    const safeIndex = Math.max(0, Math.min(startIndex, images.length - 1));
    state.value = { images, index: safeIndex };
  }

  function openImage(src: string, alt?: string) {
    openImages([{ src, alt }], 0);
  }

  function next() {
    const s = state.value;
    if (!s || s.images.length <= 1) return;
    state.value = { ...s, index: (s.index + 1) % s.images.length };
  }

  function prev() {
    const s = state.value;
    if (!s || s.images.length <= 1) return;
    state.value = { ...s, index: (s.index - 1 + s.images.length) % s.images.length };
  }

  function close() {
    state.value = null;
    const t = triggerEl.value;
    if (t) {
      queueMicrotask(() => {
        try {
          t.focus();
        } catch {
          /* element may have been unmounted by now; ignore silently. */
        }
      });
    }
  }

  return { isOpen, currentImage, position, openImages, openImage, next, prev, close };
}
