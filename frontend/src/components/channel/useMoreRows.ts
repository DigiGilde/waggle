import { computed, nextTick, type ComputedRef, type Ref } from 'vue';

export const PAGE_SIZE = 100;

/** The first `limit` rows of a long list, and the next PAGE_SIZE on request. */
export function useMoreRows<T>(
  rows: Readonly<Ref<T[]>>,
  limit: Ref<number>,
  list: Readonly<Ref<HTMLElement | null>>,
): { shown: ComputedRef<T[]>; showMore: () => Promise<void> } {
  const shown = computed(() => rows.value.slice(0, limit.value));

  /** The button moves down or disappears, so focus goes on to the first new row. */
  async function showMore(): Promise<void> {
    const firstNew = shown.value.length;
    limit.value += PAGE_SIZE;
    await nextTick();
    list.value?.querySelectorAll<HTMLElement>(':scope > nldd-list-item')[firstNew]?.focus();
  }
  return { shown, showMore };
}
