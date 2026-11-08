import type { ScheduledPost } from '../types/api';

export const EDIT_FORGOTTEN_AFTER_MS = 5 * 60_000;

export function isOverdue(post: ScheduledPost, now: number): boolean {
  return (
    post.state === 'scheduled' &&
    !!post.scheduled_at &&
    new Date(post.scheduled_at).getTime() <= now
  );
}

export function isForgottenEdit(post: ScheduledPost, now: number): boolean {
  if (post.state !== 'scheduled' || !post.scheduled_at || !post.editing_until) return false;
  return (
    new Date(post.editing_until).getTime() > now &&
    new Date(post.scheduled_at).getTime() + EDIT_FORGOTTEN_AFTER_MS <= now
  );
}
