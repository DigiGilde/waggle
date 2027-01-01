import { onBeforeUnmount, onMounted, toValue, watch, type MaybeRefOrGetter } from 'vue';

/**
 * Body-scroll-lock for modal/overlay components.
 *
 * Locks document.body scroll while at least one overlay using this composable
 * is mounted, and restores the page exactly on unmount. One that stays mounted
 * while it is closed passes `isOpen`, and locks for as long as that holds.
 * A module-level ref-counter handles nested overlays (e.g. CardDetailsModal +
 * ImageLightbox): the lock engages on the first mount and only lifts when the
 * last unmounts.
 *
 * Registering the hooks at the top level (not inside onMounted) ensures Vue
 * always sees the cleanup hook regardless of async setup timing.
 */
let lockCount = 0;
let previousOverflow = '';
let previousPaddingRight = '';

function lock() {
  if (lockCount === 0) {
    const body = document.body;
    previousOverflow = body.style.overflow;
    previousPaddingRight = body.style.paddingRight;

    // Compensate for the scrollbar that vanishes with overflow:hidden so the
    // page content doesn't shift right (classic scrollbars; no-op on overlay
    // scrollbars where the gap is 0).
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    if (scrollbarWidth > 0) {
      const current = parseInt(window.getComputedStyle(body).paddingRight, 10) || 0;
      body.style.paddingRight = `${current + scrollbarWidth}px`;
    }

    body.style.overflow = 'hidden';
  }
  lockCount += 1;
}

function unlock() {
  if (lockCount === 0) return;
  lockCount -= 1;
  if (lockCount === 0) {
    document.body.style.overflow = previousOverflow;
    document.body.style.paddingRight = previousPaddingRight;
  }
}

export function useScrollLock(isOpen: MaybeRefOrGetter<boolean> = true) {
  let isLocking = false;
  function follow(open: boolean) {
    if (open === isLocking) return;
    isLocking = open;
    if (open) lock();
    else unlock();
  }
  onMounted(() => follow(toValue(isOpen)));
  watch(() => toValue(isOpen), follow);
  onBeforeUnmount(() => follow(false));
}
