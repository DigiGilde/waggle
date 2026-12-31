import { deepActiveElement } from './deepActiveElement';

const FOCUSABLE = 'a[href], button, input, textarea, select, [contenteditable]:not([contenteditable="false"]), [tabindex]';

/**
 * Tab stops in tree order, descending into open shadow roots: the focusable
 * `<button>` of an `<nldd-button>` lives there, not on its host. A closed
 * calendar inside a date field is in the DOM too, hence the visibility check.
 */
export function tabStops(root: ParentNode): HTMLElement[] {
  const out: HTMLElement[] = [];
  const visit = (el: Element) => {
    if (
      el instanceof HTMLElement && el.matches(FOCUSABLE) && el.tabIndex >= 0
      && !el.hasAttribute('disabled') && el.checkVisibility()
    ) out.push(el);
    for (const c of Array.from(el.shadowRoot?.children ?? [])) visit(c);
    for (const c of Array.from(el.children)) visit(c);
  };
  for (const c of Array.from(root.children)) visit(c);
  return out;
}

/**
 * Keydown handler that sends Tab from the last stop in `container` to the first,
 * and Shift+Tab from the first (or the container itself) to the last. Attach it
 * with capture: nldd-popover closes itself on exactly those two presses.
 */
export function loopTab(container: HTMLElement, e: KeyboardEvent): void {
  if (e.key !== 'Tab') return;
  const stops = tabStops(container);
  if (!stops.length) return;
  const active = deepActiveElement();
  const atEdge = e.shiftKey ? active === stops[0] || active === container : active === stops.at(-1);
  if (!atEdge) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  (e.shiftKey ? stops.at(-1) : stops[0])?.focus({ focusVisible: true } as FocusOptions);
}
