/** The value of the `nldd-menu-item` that was selected, or null.
 *
 * `select` carries no detail, so the item is identified through `e.target`:
 * the event is composed, so it re-targets to the host on its way out. */
export function menuItemValue(e: Event): string | null {
  const el = e.target;
  if (!(el instanceof HTMLElement)) return null;
  return el.getAttribute('value') || null;
}
