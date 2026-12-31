// Where a floating surface must render to stay above the modal that spawned it.
//
// A modal <dialog> lives in the top layer, which sits above the whole normal
// painting order: an element in <body> cannot reach it with any z-index, and the
// popover API does not help either - a popover only paints above a modal dialog
// when it is a descendant of that dialog. So anything that used to escape a
// clipping ancestor with `Teleport to="body"` has to teleport into the open
// modal instead.
//
// The host is the <nldd-window> element itself: its light-DOM children are
// slotted into the dialog, and a position:fixed child of an untransformed dialog
// is neither clipped by its overflow:hidden nor re-based to its box.
//
// Nested modals (the lightbox, the file previews) do NOT belong here - they are
// dialogs of their own and stack by open order wherever they are mounted.
import { computed, ref } from 'vue';

const stack = ref<HTMLElement[]>([]);

/** Teleport target: the innermost open modal, or `body` when none is open. */
export const overlayHost = computed<HTMLElement | 'body'>(() => stack.value.at(-1) ?? 'body');

export function pushOverlayHost(el: HTMLElement) {
  stack.value = [...stack.value, el];
}

export function popOverlayHost(el: HTMLElement) {
  const i = stack.value.lastIndexOf(el);
  if (i !== -1) stack.value = stack.value.toSpliced(i, 1);
}

/** Same target, for popups that append themselves instead of using <Teleport>. */
export function overlayHostElement(): HTMLElement {
  const host = overlayHost.value;
  return host === 'body' ? document.body : host;
}

/**
 * Whether any modal owns the keyboard, for the single-key shortcut guards.
 *
 * The DOM query stays as a fallback: it still catches the surfaces this store
 * knows nothing about - any hand-rolled `aria-modal` overlay, or a
 * popover marked `data-overlay`. It cannot see
 * into a shadow root, which is exactly why the stack exists.
 */
export function isOverlayOpen(): boolean {
  return stack.value.length > 0
    || document.querySelector('[aria-modal="true"], [data-overlay], dialog[open]') !== null;
}

/**
 * Whether something is layered above the open Modal the caller itself sits in
 * (so isOverlayOpen() above is unconditionally true): a second dialog on the
 * stack, or a hand-rolled overlay that is not on it (the image lightbox, a
 * time-picker). The DOM query sees only the latter, not a Modal's own
 * shadow-DOM dialog (see isOverlayOpen's comment).
 */
export function isNestedOverlayOpen(): boolean {
  return stack.value.length > 1
    || document.querySelector('[aria-modal="true"], [data-overlay]') !== null;
}
