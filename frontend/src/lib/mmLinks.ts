import type { MattermostSourceData } from '../types/api';

export type MmScheme = 'https' | 'mattermost';

// The backend avatar proxy, in one place. `avatarVersion` is Mattermost's own
// last_picture_update: it is the cache key, so it is left out entirely where
// the caller has none (the unread listing hands out participant ids without
// one) rather than sent empty, which busts nothing and only splits the cache.
export function mmAvatarUrl(
  userId: string,
  accountId: string | null | undefined,
  avatarVersion?: string | number | null,
): string {
  const version = avatarVersion ? `v=${encodeURIComponent(avatarVersion)}&` : '';
  return `/api/mm/avatar/${encodeURIComponent(userId)}?${version}account_id=${encodeURIComponent(accountId ?? '')}`;
}

// Returns the URL scheme to use based on the user's desktop-app preference.
export function mmSchemeFor(preferDesktopApp: boolean): MmScheme {
  return preferDesktopApp ? 'mattermost' : 'https';
}

// Open a Mattermost link the way an `<a target="_blank" rel="noopener noreferrer">`
// would: the desktop app through its own scheme, the web app in a new tab.
export function openMmLink(href: string): void {
  if (href.startsWith('mattermost:')) window.location.assign(href);
  else window.open(href, '_blank', 'noopener,noreferrer');
}

// Convert an https permalink to the same URL under the requested scheme.
// Returns null when the input is empty or not a valid URL.
export function toMmUrl(
  permalink: string | null | undefined,
  scheme: MmScheme,
): string | null {
  if (!permalink) return null;
  try {
    const u = new URL(permalink);
    return `${scheme}://${u.host}${u.pathname}${u.search}${u.hash}`;
  } catch {
    return null;
  }
}

// Derives team and channel URLs under the requested scheme. Permalink format
// is "<host>/<optional subpath>/<team>/pl/<post_id>" - some Mattermost
// instances are mounted under a subpath (e.g. https://example.org/chat/...).
// Returns null on a malformed permalink or when channel_name is missing -
// call-site renders plain text in that case.
/**
 * Permalink to one post, from what the Postvak knows: the account's API root
 * and the channel's team slug.
 *
 * Without a team - a DM or group message - the link goes through
 * `/_redirect/pl/{id}`, the route Mattermost added for exactly that. A bare
 * `/pl/{id}` is not a route: the web client reads the first path segment as a
 * team name and lands on its "team not found" error page.
 */
export function postPermalink(
  baseUrl: string | null | undefined,
  teamSlug: string | null | undefined,
  postId: string,
): string | null {
  if (!baseUrl || !postId) return null;
  const webBase = baseUrl.replace(/\/api\/v4\/?$/, '');
  return teamSlug
    ? `${webBase}/${teamSlug}/pl/${postId}`
    : `${webBase}/_redirect/pl/${postId}`;
}

// MM "open DM with @user" URL (.../messages/@user), host/team derived from
// the card permalink like parseMmLinks. Null on a malformed permalink.
export function mentionUrl(
  permalink: string | null | undefined,
  username: string,
  scheme: MmScheme,
): string | null {
  if (!permalink || !username) return null;
  try {
    const u = new URL(permalink);
    const parts = u.pathname.split('/').filter(Boolean);
    const plIdx = parts.indexOf('pl');
    if (plIdx < 1) return null;
    const team = parts[plIdx - 1];
    // A direct message's permalink has no team, and `_redirect` only knows `pl`.
    if (team === '_redirect') return null;
    const subpath = parts.slice(0, plIdx - 1).join('/');
    const base = subpath ? `${scheme}://${u.host}/${subpath}` : `${scheme}://${u.host}`;
    return `${base}/${team}/messages/@${encodeURIComponent(username)}`;
  } catch {
    return null;
  }
}

export function parseMmLinks(
  sd: MattermostSourceData,
  scheme: MmScheme,
): { channelUrl: string; teamUrl: string } | null {
  if (!sd.permalink || !sd.channel_name) return null;
  try {
    const u = new URL(sd.permalink);
    const parts = u.pathname.split('/').filter(Boolean);
    // Locate the 'pl' segment; the team is always the segment immediately
    // before it, and any segments before that form the MM mount subpath.
    const plIdx = parts.indexOf('pl');
    if (plIdx < 1 || plIdx === parts.length - 1) return null;
    const team = parts[plIdx - 1];
    const subpath = parts.slice(0, plIdx - 1).join('/');
    const base = subpath ? `${scheme}://${u.host}/${subpath}` : `${scheme}://${u.host}`;
    return {
      channelUrl: `${base}/${team}/channels/${sd.channel_name}`,
      teamUrl: `${base}/${team}`,
    };
  } catch {
    return null;
  }
}
