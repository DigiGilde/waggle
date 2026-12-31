import { onScopeDispose } from 'vue';
import { useRouter, type RouteLocationRaw } from 'vue-router';

/**
 * Leaves the page for the one above it. When the reader came from there this is
 * a step back, so that page returns as it was left. Any other way in has no
 * such page behind it. One step at a time: the page stays up while the session
 * is checked, and a second step back would go too far.
 */
export function useStepUp(): (to: RouteLocationRaw) => void {
  const router = useRouter();
  let leaving = false;
  const settled = () => {
    leaving = false;
  };
  const stopListening = [router.afterEach(settled), router.onError(settled)];
  onScopeDispose(() => {
    for (const stop of stopListening) stop();
  });
  return (to) => {
    if (leaving) return;
    leaving = true;
    if (router.options.history.state.back === router.resolve(to).href) router.back();
    else void router.push(to);
  };
}
