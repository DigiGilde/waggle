/**
 * The element behind a Vue function ref, which receives the element itself on a
 * plain tag and the component instance on a component (SafeMarkdown).
 */
export function refElement(ref: unknown): HTMLElement | null {
  if (ref instanceof HTMLElement) return ref;
  const el = (ref as { $el?: unknown } | null)?.$el;
  return el instanceof HTMLElement ? el : null;
}
