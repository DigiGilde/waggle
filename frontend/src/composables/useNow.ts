import { onScopeDispose, readonly, ref } from 'vue';

const TICK_MS = 15_000;

const now = ref(Date.now());
let subscribers = 0;
let timer: ReturnType<typeof setInterval> | undefined;

/** A clock that ticks every 15s, on one interval shared by all callers. */
export function useNow() {
  if (subscribers++ === 0) {
    now.value = Date.now();
    timer = setInterval(() => {
      now.value = Date.now();
    }, TICK_MS);
  }
  onScopeDispose(() => {
    if (--subscribers === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  });
  return readonly(now);
}

export function _resetNowForTests(): void {
  clearInterval(timer);
  timer = undefined;
  subscribers = 0;
}
