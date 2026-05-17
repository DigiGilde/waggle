import type { MattermostSourceData } from '../types/api';

export type MmScheme = 'https' | 'mattermost';

// Returns the URL scheme to use based on the user's desktop-app preference.
export function mmSchemeFor(preferDesktopApp: boolean): MmScheme {
  return preferDesktopApp ? 'mattermost' : 'https';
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
