import type { ScheduledPost } from '../types/api';
import { formatScheduleLabel } from './scheduledTime';

// Longer than the 30 seconds the backend waits for Mattermost's answer.
const CHECKING_AFTER_MS = 60_000;

/** What to tell about a post that did not go out in one go, or null. */
export function sendProgressNote(post: ScheduledPost, now: number): string | null {
  if (post.state === 'scheduled' && post.scheduled_at && post.sending_attempts > 0) {
    return `Het verzenden is nog niet gelukt. Volgende poging: ${formatScheduleLabel(post.scheduled_at)}.`;
  }
  if (
    post.state === 'sending' &&
    post.last_attempt_at &&
    new Date(post.last_attempt_at).getTime() + CHECKING_AFTER_MS <= now
  ) {
    return 'Het verzenden werd onderbroken. Waggle controleert of het bericht is aangekomen.';
  }
  return null;
}
