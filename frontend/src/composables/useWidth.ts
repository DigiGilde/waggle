import { onScopeDispose, readonly, ref, watch, type Ref } from 'vue';

/** The width of an element, and `expected` until it is there to measure. */
export function useWidth(el: Readonly<Ref<HTMLElement | null>>, expected: number): Readonly<Ref<number>> {
  const width = ref(expected);
  const observer = new ResizeObserver(([entry]) => {
    width.value = entry!.contentRect.width;
  });
  watch(el, (now, before) => {
    if (before) observer.unobserve(before);
    if (now) observer.observe(now);
  }, { flush: 'post', immediate: true });
  onScopeDispose(() => observer.disconnect());
  return readonly(width);
}
