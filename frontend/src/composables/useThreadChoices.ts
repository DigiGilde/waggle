/**
 * What the reader does with the threads in a list of messages: open and fold
 * them, and follow or stop following their replies. Kept for the visit, per
 * root, and read by `buildEntries` through `choices`.
 */
import { computed, ref } from 'vue';

import { useSetThreadFollowing } from '../api/unread';
import { notificationBus } from '../components/notifications';
import type { BlockChoices, ThreadBlock } from '../lib/threadBlocks';

interface ThreadChoicesOptions {
  accountId: () => string;
  channelId: () => string;
  /** Fetch again what would not load: a failed thread's footer is its retry. */
  retry: () => unknown;
}

export function useThreadChoices(opts: ThreadChoicesOptions) {
  const toggledOpen = ref(new Map<string, boolean>());
  /** Optimistic, and kept for the visit once the write succeeded. */
  const followOverride = ref(new Map<string, boolean>());
  const followBusy = ref(new Set<string>());
  const setThreadFollowing = useSetThreadFollowing();

  const choices = computed<BlockChoices>(() => ({
    toggledOpen: toggledOpen.value,
    followOverride: followOverride.value,
  }));

  function setOpen(rootId: string, open: boolean): void {
    toggledOpen.value = new Map(toggledOpen.value).set(rootId, open);
  }

  function toggleThread(block: ThreadBlock): void {
    if (block.failed) void opts.retry();
    else setOpen(block.rootId, !block.open);
  }

  async function setFollowing(block: ThreadBlock, following: boolean): Promise<void> {
    const { rootId } = block;
    // Following decides what stands open on load, not on the click: opening
    // is the button beside it, and one click doing both is two actions.
    setOpen(rootId, block.open);
    followOverride.value = new Map(followOverride.value).set(rootId, following);
    followBusy.value = new Set(followBusy.value).add(rootId);
    try {
      await setThreadFollowing.mutateAsync({
        accountId: opts.accountId(),
        channelId: opts.channelId(),
        threadId: rootId,
        following,
      });
    } catch {
      const overrides = new Map(followOverride.value);
      overrides.delete(rootId);
      followOverride.value = overrides;
      notificationBus.add({
        message: following ? 'Antwoorden volgen is mislukt.' : 'Stoppen met volgen is mislukt.',
      });
    } finally {
      const busy = new Set(followBusy.value);
      busy.delete(rootId);
      followBusy.value = busy;
    }
  }

  return { choices, followBusy, setOpen, toggleThread, setFollowing };
}
