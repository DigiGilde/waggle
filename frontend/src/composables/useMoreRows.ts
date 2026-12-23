import { computed, nextTick, onMounted, watch, type ComputedRef, type Ref } from 'vue';

import { centerInScrollport, pageView } from '../lib/scrollport';

export const PAGE_SIZE = 100;

/** The first `limit` rows of a long list, and the next `step` on request. */
export function useMoreRows<T>(
  rows: Readonly<Ref<T[]>>,
  limit: Ref<number>,
  list: Readonly<Ref<HTMLElement | null>>,
  step = PAGE_SIZE,
): { shown: ComputedRef<T[]>; showMore: () => Promise<void> } {
  const shown = computed(() => rows.value.slice(0, limit.value));

  /** The button moves down or disappears, so focus goes on to the first new row. */
  async function showMore(): Promise<void> {
    const firstNew = shown.value.length;
    limit.value += step;
    await nextTick();
    list.value?.querySelectorAll<HTMLElement>(':scope > nldd-list-item')[firstNew]?.focus();
  }
  return { shown, showMore };
}

/** Two frames, in which NLDD gives a new panel its room and its rows. */
async function drawn(): Promise<void> {
  await nextTick();
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
}

/**
 * Brings the row of what is open into view, now and when something else opens.
 * An address can open what is anywhere in such a list.
 */
export function useOpenRow(
  { openId, index, limit, list }: {
    openId: () => string | undefined;
    /** Its place among all the rows, or -1. */
    index: () => number;
    limit: Ref<number>;
    list: Readonly<Ref<HTMLElement | null>>;
  },
): void {
  async function bringIntoView(): Promise<void> {
    const at = index();
    if (at === -1) return;
    if (at >= limit.value) limit.value = Math.ceil((at + 1) / PAGE_SIZE) * PAGE_SIZE;
    await drawn();
    const row = list.value?.querySelector<HTMLElement>('nldd-list-item[current]');
    if (!row) return;
    const { top, bottom } = row.getBoundingClientRect();
    const view = pageView(row);
    if (top < view.top || bottom > view.bottom) centerInScrollport(row);
  }
  onMounted(bringIntoView);
  watch(openId, bringIntoView);
}
