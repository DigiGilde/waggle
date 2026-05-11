import { onMounted, onBeforeUnmount, type Ref } from 'vue';

/**
 * Focus trap for modal dialogs.
 *
 * On mount: saves previous focus, moves focus to the container itself
 * (which must have tabindex="-1"). Tab/Shift+Tab cycle within the
 * container so focus never escapes. On unmount: restores focus to the
 * previously focused element.
 *
 * Registering onBeforeUnmount at the top level (not inside onMounted)
 * ensures Vue always sees the cleanup hook regardless of async setup timing.
 */
export function useFocusTrap(containerRef: Ref<HTMLElement | null>) {
  let removeListener: (() => void) | null = null;
  let previousFocus: HTMLElement | null = null;

  onMounted(() => {
    previousFocus = document.activeElement as HTMLElement;
    const container = containerRef.value;
    if (!container) return;

    // Focus the container itself so Tab moves into the modal naturally.
    // The container must have tabindex="-1" (set by CardDetailsModal).
    container.focus();

    function onKeydown(e: KeyboardEvent) {
      if (e.key !== 'Tab') return;
      // container is non-null here - the guard above ensures we only register
      // this listener when container is defined. Non-null assertion is safe.
      const focusables = Array.from(
        container!.querySelectorAll<HTMLElement>(
          'a:not([disabled]), button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }

    container.addEventListener('keydown', onKeydown);
    removeListener = () => container.removeEventListener('keydown', onKeydown);
  });

  onBeforeUnmount(() => {
    removeListener?.();
    removeListener = null;
    previousFocus?.focus();
  });
}
