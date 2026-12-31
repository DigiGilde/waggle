import type { AccountStatusResponse } from '../../types/api';

/** What the status dialog starts from. */
export interface StatusDraft {
  /** The row to change; without it the dialog makes a new one. */
  id: string | null;
  /** Set right away, or running already: only the end is asked. */
  beginFixed: boolean;
  /** Fixed for something that exists; null lets the user choose. */
  accountId: string | null;
  /** '' is none chosen. */
  emoji: string;
  text: string;
  /** null is now. */
  startsAt: string | null;
  /** null is no end, or not chosen yet: see `noEnd`. */
  endsAt: string | null;
  noEnd: boolean;
}

/** What Mattermost makes of a status without an emoji: it would not show that
 * status next to a name at all. */
export const NO_EMOJI = 'speech_balloon';

/** A new status: for now, or planned from `startsAt`. */
export function newStatusDraft(startsAt: string | null = null): StatusDraft {
  return {
    id: null,
    beginFixed: startsAt === null,
    accountId: null,
    emoji: '',
    text: '',
    startsAt,
    endsAt: null,
    noEnd: startsAt === null,
  };
}

/** Servers Waggle can reach now: one with a dead token has to be linked again first. */
export function usableAccounts(accounts: readonly AccountStatusResponse[]): AccountStatusResponse[] {
  return accounts.filter((a) => a.connected && a.status === 'ok');
}
