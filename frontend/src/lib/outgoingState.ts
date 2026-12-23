import type { ScheduledPost, ScheduledPostState } from '../types/api';

const STATE_LABEL: Record<ScheduledPostState, string> = {
  draft: 'Concept',
  scheduled: 'Ingepland',
  sending: 'Wordt verzonden',
  sent: 'Verzonden',
  cancelled: 'Afgebroken',
  failed: 'Mislukt',
};

type Stopped = Pick<ScheduledPost, 'state' | 'cancellation_reason'>;

/** Held back because the conversation moved on: nothing went wrong, the user decides. */
export function isHeldBack(post: Stopped): boolean {
  return post.state === 'cancelled' && post.cancellation_reason === 'thread_changed';
}

export function outgoingStateLabel(post: Stopped): string {
  return isHeldBack(post) ? 'Tegengehouden' : STATE_LABEL[post.state];
}
