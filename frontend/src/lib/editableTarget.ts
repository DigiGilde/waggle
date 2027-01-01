/**
 * True when the event's innermost target is a text-editing control.
 *
 * Reads `composedPath()[0]` rather than `e.target` so it pierces a web
 * component's shadow DOM: a keydown from inside an `<nldd-text-field>`'s shadow
 * `<input>` retargets `e.target` to the host element, whose tag is neither
 * INPUT/TEXTAREA/SELECT nor contentEditable. Without piercing, a single-key
 * shortcut (WCAG 2.1.4) fires while the user is typing in an NLDD field.
 */
export function isEditableTarget(e: Event): boolean {
  const path = e.composedPath();
  const el: unknown = path.length > 0 ? path[0] : e.target;
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return el.isContentEditable || el.hasAttribute('data-typing-surface');
}
