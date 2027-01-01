import { computed, reactive, type WritableComputedRef } from 'vue';

const unfolded = reactive(new Set<string>());

/**
 * Whether a long message is shown in full. Kept apart from its row, which is
 * gone while the reader is on another page: back in the list everything is as
 * tall as it was, and the reader at the same place in it.
 */
export function useUnfolded(id: () => string): WritableComputedRef<boolean> {
  return computed({
    get: () => unfolded.has(id()),
    set: (value) => {
      if (value) unfolded.add(id());
      else unfolded.delete(id());
    },
  });
}

export function _resetUnfoldedForTests(): void {
  unfolded.clear();
}
