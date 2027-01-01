/**
 * "Bewerken" for a failed or cancelled message: take it back as a draft where it
 * can be read, changed and sent again, then clear the stopped row so it stops
 * counting as unsent.
 *
 * - A card row loads its text as the card's draft and opens the card.
 * - A card-less (Postvak) reply first gets a card for its thread root, the same
 *   promote "Zet op takenlijst" does, and then goes the card way.
 * - A new message becomes a new-message concept and opens in the composer.
 *
 * The draft is written before the row is dismissed: dismissing frees the files
 * no live row holds, and the draft is what keeps the attachments alive.
 */
import { ref } from 'vue';

import { useCreateNewMessageDraft, useDismissScheduled, useSaveDraft } from '../api/outgoingPosts';
import { usePromotePost } from '../api/promote';
import { notificationBus } from '../components/notifications';
import { useComposer } from '../stores/composer';
import type { ScheduledPost } from '../types/api';

// Module-level so a second click, from either list, cannot open a row twice.
const pendingIds = ref<ReadonlySet<string>>(new Set<string>());

function setPending(id: string, on: boolean): void {
  const next = new Set(pendingIds.value);
  if (on) next.add(id);
  else next.delete(id);
  pendingIds.value = next;
}

export function useOpenStoppedPost(openCard: (cardId: string) => void) {
  const saveDraft = useSaveDraft();
  const promote = usePromotePost();
  const createDraft = useCreateNewMessageDraft();
  const dismiss = useDismissScheduled();
  const composer = useComposer();

  function isOpening(postId: string): boolean {
    return pendingIds.value.has(postId);
  }

  async function cardFor(post: ScheduledPost): Promise<string> {
    if (post.card_id !== null) return post.card_id;
    const res = await promote.mutateAsync({
      accountId: post.account_id ?? '',
      channelId: post.channel_id ?? '',
      postId: post.root_id ?? '',
      destination: { track: 'todo', stage: 'doe-nu' },
    });
    return res.card.id;
  }

  async function open(post: ScheduledPost): Promise<void> {
    if (isOpening(post.id)) return;
    setPending(post.id, true);
    const fileRefs = post.files.map((f) => f.ref);
    try {
      if (post.card_id === null && !post.root_id) {
        const draft = await createDraft.mutateAsync({
          content: post.content,
          fileRefs,
          accountId: post.account_id,
          channelId: post.channel_id,
          channelType: post.channel_type,
          channelDisplayName: post.channel_display_name,
          teamDisplayName: post.team_display_name,
        });
        dismiss.mutate(post.id);
        composer.open(draft.id);
        return;
      }
      const cardId = await cardFor(post);
      await saveDraft.mutateAsync({ cardId, content: post.content, fileRefs });
      dismiss.mutate(post.id);
      openCard(cardId);
    } catch (err) {
      notificationBus.add({
        message: (err as Error).message || 'Het bericht kon niet worden geopend. Probeer het opnieuw.',
        variant: 'critical',
      });
    } finally {
      setPending(post.id, false);
    }
  }

  return { open, isOpening };
}

export function _resetOpenStoppedPostForTests(): void {
  pendingIds.value = new Set<string>();
}
