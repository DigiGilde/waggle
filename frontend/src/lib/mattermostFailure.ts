/** What a page says when Mattermost does not hand over its data. */
import { ApiError } from '../api/client';
import { isRateLimited, isTokenExpired } from '../api/unread';

/** For when reconnecting is what helps. Where that happens is the status
 *  banner's to say, above the page. */
export function relinkText(what: string): string {
  return `${what} kunnen niet worden geladen tot de Mattermost-koppeling is hersteld.`;
}

// 401 while the token has just died, 404 once the account is marked expired:
// the server then no longer counts it as linked.
function needsRelink(error: unknown): boolean {
  return isTokenExpired(error) || (error instanceof ApiError && error.status === 404);
}

/** One sentence for the errors of every server at once. */
export function failureText(errors: readonly unknown[], what: string): string {
  if (errors.some(isRateLimited)) {
    return 'Mattermost limiteert onze aanvragen. Probeer het over een paar minuten opnieuw.';
  }
  if (errors.length > 0 && errors.every(needsRelink)) return relinkText(what);
  return 'Mattermost is niet bereikbaar.';
}
