// Module-level open-state for the new-message ComposeOverlay, so any surface
// (top-nav button, keyboard shortcut, a concept in the Concepten list) can open
// the single app-global composer.
import { readonly, ref } from 'vue';

import { isDraftDiscarding, isDraftPending } from '../lib/pendingDrafts';

const isOpen = ref(false);
// The new-message concept the overlay should edit. null = start a fresh message.
const draftId = ref<string | null>(null);
// A person the fresh message is addressed to, e.g. from a profile card.
const recipient = ref<ComposeRecipient | null>(null);

export interface ComposeRecipient {
  accountId: string;
  userId: string;
  displayName: string;
  username: string;
  avatarVersion: number;
}

export function useComposer() {
  return {
    isOpen: readonly(isOpen),
    draftId: readonly(draftId),
    recipient: readonly(recipient),
    // Pass a concept id to reopen that draft; omit it for a fresh, blank message.
    open(id?: string) {
      // A concept locked by an in-progress send is not editable until it
      // settles, and one on its way out must not be reopened either.
      if (id && (isDraftPending(id) || isDraftDiscarding(`nm:${id}`))) return;
      draftId.value = id ?? null;
      recipient.value = null;
      isOpen.value = true;
    },
    // A fresh message with the person already in "Aan".
    openTo(to: ComposeRecipient) {
      draftId.value = null;
      recipient.value = { ...to };
      isOpen.value = true;
    },
    close() {
      isOpen.value = false;
    },
    toggle() {
      if (!isOpen.value) {
        draftId.value = null;
        recipient.value = null;
      }
      isOpen.value = !isOpen.value;
    },
  };
}
