/**
 * Shared send-lifecycle state for concepts, surviving composer close/reopen:
 *
 * - Pending locks: a concept whose send is in progress (undo window or
 *   in-flight schedule) stays alive server-side as the safety net, but must
 *   not be editable elsewhere until the send settles.
 * - Attempt keys: one idempotency key per logical message, minted at the first
 *   send-or-schedule click and reused on a retry of the same content so the
 *   backend/Mattermost dedupe engages. Dropped when the content changes or the
 *   message is definitively delivered.
 */
import { reactive } from 'vue';

const locked = reactive(new Set<string>());
const attempts = new Map<string, string>();

export function lockPendingDraft(id: string): void {
  locked.add(id);
}

export function unlockPendingDraft(id: string): void {
  locked.delete(id);
}

/** Reactive when read inside a computed/render (backed by a reactive Set). */
export function isDraftPending(id: string): boolean {
  return locked.has(id);
}

// crypto.randomUUID needs a secure context (https or localhost); fall back to a
// Math.random id. 36 chars fits the server's 64-char idempotency_key cap.
export function newIdempotencyKey(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `key-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** The attempt key for a draft: reuse the stored one, or mint and store. */
export function attemptKeyFor(id: string): string {
  let key = attempts.get(id);
  if (!key) {
    key = newIdempotencyKey();
    attempts.set(id, key);
  }
  return key;
}

/** Store an already-minted key once a late autosave-create hands back its row id. */
export function adoptAttemptKey(id: string, key: string): void {
  attempts.set(id, key);
}

export function clearAttemptKey(id: string): void {
  attempts.delete(id);
}

export function _resetPendingDraftsForTests(): void {
  locked.clear();
  attempts.clear();
}
