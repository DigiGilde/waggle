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
const FOCUSABLE_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  // nldd-radio-button-field keeps a hidden input in its shadow root.
  'input:not([disabled]):not([hidden]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  '[contenteditable]:not([contenteditable="false"]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Tabbables in tree order, descending into open shadow roots. A web component
 * (e.g. `<nldd-button>`) carries no host tabindex - its focusable `<button>`
 * lives in the shadow root - so a light-DOM `querySelectorAll` misses it and the
 * trap leaks to the background (WCAG 2.4.3). The markdown editor is caught via
 * the `[contenteditable]` clause. Shadow children render inside the host, so they are
 * visited before the host's light children to keep tab order.
 *
 * Known limit: a host that projects light focusables through a `<slot>` placed
 * *after* a shadow-internal focusable gets those two mis-ordered (slots are not
 * resolved to their assigned position). None of the current trap consumers do
 * this; revisit if the composer's overlay grows one.
 */
export function collectTabbables(root: ParentNode): HTMLElement[] {
  const out: HTMLElement[] = [];
  const visit = (el: Element) => {
    if (el.matches(FOCUSABLE_SELECTOR)) out.push(el as HTMLElement);
    const shadow = (el as HTMLElement).shadowRoot;
    if (shadow) for (const c of Array.from(shadow.children)) visit(c);
    for (const c of Array.from(el.children)) visit(c);
  };
  for (const c of Array.from(root.children)) visit(c);
  return out;
}

/**
 * The innermost focused element, descending through shadow roots: focusing a
 * shadow control retargets `document.activeElement` to its host, so a plain
 * `document.activeElement === last` check would never match a collected shadow
 * focusable.
 */
export function deepActiveElement(): Element | null {
  let el: Element | null = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

export function useFocusTrap(containerRef: Ref<HTMLElement | null>) {
  let removeListener: (() => void) | null = null;
  let previousFocus: HTMLElement | null = null;

  onMounted(() => {
    previousFocus = document.activeElement as HTMLElement;
    const container = containerRef.value;
    if (!container) return;

    // Focus the container itself so Tab moves into the modal naturally.
    // The container must have tabindex="-1".
    container.focus();

    function onKeydown(e: KeyboardEvent) {
      if (e.key !== 'Tab') return;
      // container is non-null here - the guard above ensures we only register
      // this listener when container is defined. Non-null assertion is safe.
      const focusables = collectTabbables(container!);
      if (focusables.length === 0) {
        // Nothing to move to - keep focus on the container rather than leak out.
        e.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = deepActiveElement();
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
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
