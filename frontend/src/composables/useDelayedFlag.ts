import { onScopeDispose, ref, watch, type Ref } from 'vue';

/**
 * True only once `source` has stayed true for `delayMs`.
 *
 * For "busy" text that would otherwise flash. A save that completes in 50ms
 * should say nothing at all - the control has already moved, so the flash adds
 * noise, not information.
 *
 * One second is the point where a delay stops feeling instant and people start
 * wondering whether anything happened (Nielsen's response-time limits). Below
 * it, silence reads as "done"; above it, silence reads as "broken".
 */
export function useDelayedFlag(source: Ref<boolean>, delayMs = 1000): Ref<boolean> {
  const shown = ref(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  watch(
    source,
    (on) => {
      clearTimeout(timer);
      if (!on) {
        shown.value = false;
        return;
      }
      timer = setTimeout(() => {
        shown.value = true;
      }, delayMs);
    },
    { immediate: true },
  );

  onScopeDispose(() => clearTimeout(timer));

  return shown;
}
