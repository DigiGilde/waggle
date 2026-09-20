/**
 * "Zet terug naar concept" for a failed/cancelled new-message scheduled message:
 * recreate a new-message concept from the row (content, target, attachments) so
 * the user can revise and re-plan it - the new-message mirror of the card flow
 * that loads a failed post back onto its card as a draft.
 *
 * Order matters: the concept is created FIRST, while the terminal row still
 * exists. A terminal row keeps its attachment bytes on disk, and once the
 * concept (a non-terminal row) references the same refs, "Gelezen, verberg"
 * (wipe_done) can no longer reap them - _delete_orphan_refs only frees refs no
 * active row holds. The terminal row itself stays behind, exactly like the
 * card retry flow; the wipe cleans it up later.
 *
 * Module-level state (not per component instance) so a row restored on the
 * Uitgaande-post page still shows "Als concept teruggezet" in the
 * Verzendproblemen banner, and a second click cannot create a duplicate
 * concept.
 */
import { ref } from 'vue';

import { useCreateNewMessageDraft } from '../api/outgoingPosts';
import { toastBus } from '../components/toast';
import { useComposer } from '../stores/composer';
import type { ScheduledPost } from '../types/api';

export type RestoreState = 'idle' | 'pending' | 'restored';

const restoredIds = ref<ReadonlySet<string>>(new Set<string>());
const pendingIds = ref<ReadonlySet<string>>(new Set<string>());

function withId(set: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(set);
  next.add(id);
  return next;
}

function withoutId(set: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(set);
  next.delete(id);
  return next;
}

export function useRestoreConcept() {
  const createDraft = useCreateNewMessageDraft();
  const composer = useComposer();

  function restoreState(postId: string): RestoreState {
    if (restoredIds.value.has(postId)) return 'restored';
    if (pendingIds.value.has(postId)) return 'pending';
    return 'idle';
  }

  function restore(post: ScheduledPost): void {
    // Card rows retry via their card draft, and a card-less reply answers a
    // thread rather than being a new message; never restore the same row twice.
    if (post.card_id !== null || post.root_id || restoreState(post.id) !== 'idle') return;
    pendingIds.value = withId(pendingIds.value, post.id);
    createDraft.mutate(
      {
        content: post.content,
        fileRefs: post.files.map((f) => f.ref),
        accountId: post.account_id,
        channelId: post.channel_id,
        channelType: post.channel_type,
        channelDisplayName: post.channel_display_name,
        teamDisplayName: post.team_display_name,
      },
      {
        onSuccess: (draft) => {
          restoredIds.value = withId(restoredIds.value, post.id);
          toastBus.add({
            message: 'Het bericht staat weer als concept onder Concepten.',
            variant: 'success',
            durationMs: 6000,
            actionLabel: 'Open concept',
            onAction: () => composer.open(draft.id),
          });
        },
        onError: () => {
          toastBus.add({
            message: 'Terugzetten naar concept is mislukt. Probeer het opnieuw.',
            variant: 'error',
            durationMs: 8000,
          });
        },
        onSettled: () => {
          pendingIds.value = withoutId(pendingIds.value, post.id);
        },
      },
    );
  }

  return { restore, restoreState };
}

export function _resetRestoreConceptForTests(): void {
  restoredIds.value = new Set<string>();
  pendingIds.value = new Set<string>();
}
