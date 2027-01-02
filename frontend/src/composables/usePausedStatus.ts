import { onScopeDispose, readonly, ref, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue';

/** Spoken on every key, the text would talk over the typing. */
const PAUSE_MS = 600;

/**
 * The text for a live region that follows a search field: it takes over `text`
 * once neither that nor `query` has changed for a moment. An empty text clears
 * it at once.
 */
export function usePausedStatus(
  text: MaybeRefOrGetter<string>,
  query: MaybeRefOrGetter<string>,
): Readonly<Ref<string>> {
  const spoken = ref(toValue(text));
  let timer: number | undefined;

  watch([() => toValue(query), () => toValue(text)], ([, next]) => {
    window.clearTimeout(timer);
    if (!next) spoken.value = '';
    else timer = window.setTimeout(() => (spoken.value = next), PAUSE_MS);
  });
  onScopeDispose(() => window.clearTimeout(timer));

  return readonly(spoken);
}
