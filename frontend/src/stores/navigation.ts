import { computed, shallowRef } from 'vue';
import type { RouteLocationNormalized, Router } from 'vue-router';

const target = shallowRef<RouteLocationNormalized | null>(null);

/**
 * Whether the reader is on the way to another page. This one stays up while the
 * session is checked and the other is loaded, and still takes keys and clicks.
 */
export const isNavigating = computed(() => target.value !== null);

/** Goes before every guard that waits for something. */
export function followNavigation(router: Router): void {
  router.beforeEach((to) => {
    target.value = to;
  });
  // One that was overtaken ends after the one that overtook it has begun.
  const settle = (to: RouteLocationNormalized) => {
    if (target.value === to) target.value = null;
  };
  router.afterEach(settle);
  router.onError((_error, to) => settle(to));
}
