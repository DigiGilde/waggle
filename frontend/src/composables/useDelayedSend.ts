import { ref, type Ref } from 'vue';
import {
  scheduleDelayedSend,
  cancelDelayedSend,
} from '../lib/delayedSend';

export interface ScheduledSend {
  key: string;
  message: string;
}

/**
 * Reactive wrapper around lib/delayedSend.
 * Exposes `queued` as a Ref<ScheduledSend[]> so components can show/hide
 * undo UI reactively. Each `schedule()` call registers the item in `queued`
 * and removes it once the timer fires or `cancel()` is called.
 */
export function useDelayedSend() {
  const queued: Ref<ScheduledSend[]> = ref([]);

  function schedule(args: {
    key: string;
    message: string;
    fire: () => Promise<unknown>;
    onCancel?: () => void;
    onError?: (err: unknown) => void;
  }) {
    // Track in reactive state
    queued.value = [...queued.value, { key: args.key, message: args.message }];

    scheduleDelayedSend({
      key: args.key,
      message: args.message,
      fire: async () => {
        // Remove from queued when the timer fires
        queued.value = queued.value.filter((s) => s.key !== args.key);
        return args.fire();
      },
      onCancel: () => {
        queued.value = queued.value.filter((s) => s.key !== args.key);
        args.onCancel?.();
      },
      onError: (err) => {
        queued.value = queued.value.filter((s) => s.key !== args.key);
        args.onError?.(err);
      },
    });
  }

  function cancel(key: string): boolean {
    const ok = cancelDelayedSend(key);
    if (ok) {
      queued.value = queued.value.filter((s) => s.key !== key);
    }
    return ok;
  }

  return { queued, schedule, cancel };
}
