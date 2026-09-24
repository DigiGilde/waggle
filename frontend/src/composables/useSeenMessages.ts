/**
 * Which messages have actually been in the viewport, for the read cursor.
 *
 * Mattermost has no per-message read flag: read state is one cursor per
 * channel. Binding that cursor to the newest message we fetched would erase a
 * message that arrived while the user was away, on every one of their clients.
 * So the cursor is bounded by this: the messages whose bottom edge has passed
 * into the viewport. `planCursors` picks the newest of those per ledger.
 */
import { computed, onScopeDispose, ref, type ComputedRef } from 'vue';

// A message taller than the viewport never reaches ratio 1, so the callback
// needs intermediate steps to fire at all while it scrolls past. Its ratio
// peaks at viewport/height, and its bottom edge entering only reports when the
// ratio crosses a step below that peak: quarter steps missed any message over
// four viewports tall, which then never counted as seen.
const THRESHOLDS = Array.from({ length: 101 }, (_, i) => i / 100);

export interface SeenMessages {
  /** Vue ref callback: `el` is null when the row unmounts. */
  observe(el: Element | null, postId: string): void;
  seen: ComputedRef<ReadonlySet<string>>;
}

export function useSeenMessages(): SeenMessages {
  const seen = ref<ReadonlySet<string>>(new Set<string>());
  const idOf = new WeakMap<Element, string>();
  const observed = new Map<string, Element>();
  let observer: IntersectionObserver | null = null;

  function handle(entries: IntersectionObserverEntry[]): void {
    const next = new Set(seen.value);
    let changed = false;
    for (const entry of entries) {
      const id = idOf.get(entry.target);
      if (!id || next.has(id)) continue;
      const root = entry.rootBounds;
      // Both halves are load-bearing. The bottom edge, not visibility alone:
      // the message being read does not count. And intersecting, not the bottom
      // edge alone: the observer reports every newly observed target once, so a
      // message rendered above the viewport - what a refetch appends while the
      // user is scrolled down - would arrive with its bottom already past.
      if (!root || !entry.isIntersecting) continue;
      if (entry.boundingClientRect.bottom > root.bottom) continue;
      next.add(id);
      changed = true;
    }
    if (changed) seen.value = next;
  }

  function ensureObserver(): IntersectionObserver | null {
    if (observer) return observer;
    if (typeof IntersectionObserver === 'undefined') return null;
    observer = new IntersectionObserver(handle, { threshold: THRESHOLDS });
    return observer;
  }

  function observe(el: Element | null, postId: string): void {
    const previous = observed.get(postId);
    if (previous && previous !== el) {
      observer?.unobserve(previous);
      observed.delete(postId);
    }
    if (!el) return;
    const io = ensureObserver();
    if (!io) return;
    idOf.set(el, postId);
    observed.set(postId, el);
    io.observe(el);
  }

  onScopeDispose(() => {
    observer?.disconnect();
    observer = null;
    observed.clear();
  });

  return { observe, seen: computed(() => seen.value) };
}
