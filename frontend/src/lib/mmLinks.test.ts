import { describe, expect, it } from 'vitest';

import { mentionUrl, mmAvatarUrl, mmSchemeFor, parseMmLinks, postPermalink, toMmUrl } from './mmLinks';
import type { MattermostSourceData } from '../types/api';

describe('mmSchemeFor', () => {
  it('returns mattermost when desktop-app is preferred', () => {
    expect(mmSchemeFor(true)).toBe('mattermost');
  });

  it('returns https when desktop-app is not preferred', () => {
    expect(mmSchemeFor(false)).toBe('https');
  });
});

describe('toMmUrl', () => {
  const permalink = 'https://mm.example.com/team/pl/abc123';

  it('converts https permalink to mattermost:// scheme', () => {
    expect(toMmUrl(permalink, 'mattermost')).toBe('mattermost://mm.example.com/team/pl/abc123');
  });

  it('returns permalink unchanged when scheme is https', () => {
    expect(toMmUrl(permalink, 'https')).toBe('https://mm.example.com/team/pl/abc123');
  });

  it('returns null for null input', () => {
    expect(toMmUrl(null, 'https')).toBeNull();
  });

  it('returns null for undefined input', () => {
    expect(toMmUrl(undefined, 'https')).toBeNull();
  });

  it('returns null for empty string', () => {
    expect(toMmUrl('', 'https')).toBeNull();
  });

  it('returns null for a non-URL string', () => {
    expect(toMmUrl('not-a-url', 'https')).toBeNull();
  });
});

describe('parseMmLinks', () => {
  function sd(overrides: Partial<MattermostSourceData> = {}): MattermostSourceData {
    return {
      post_id: 'post123',
      channel_id: 'chan1',
      permalink: 'https://mm.example.com/myteam/pl/post123',
      channel_name: 'general',
      team_name: 'myteam',
      author_username: 'alice',
      author_display_name: 'Alice',
      channel_type: 'O',
      thread_root_id: null,
      message: 'hello',
      posted_at: '2024-01-01T00:00:00Z',
      ...overrides,
    };
  }

  it('returns correct channel and team URLs under https', () => {
    const result = parseMmLinks(sd(), 'https');
    expect(result).toEqual({
      channelUrl: 'https://mm.example.com/myteam/channels/general',
      teamUrl: 'https://mm.example.com/myteam',
    });
  });

  it('returns correct channel and team URLs under mattermost://', () => {
    const result = parseMmLinks(sd(), 'mattermost');
    expect(result).toEqual({
      channelUrl: 'mattermost://mm.example.com/myteam/channels/general',
      teamUrl: 'mattermost://mm.example.com/myteam',
    });
  });

  it('returns null when channel_name is missing', () => {
    expect(parseMmLinks(sd({ channel_name: null as unknown as string }), 'https')).toBeNull();
  });

  it('returns null when permalink is missing', () => {
    expect(parseMmLinks(sd({ permalink: null as unknown as string }), 'https')).toBeNull();
  });

  it('returns null for a malformed permalink (no /team/pl/<id> structure)', () => {
    expect(parseMmLinks(sd({ permalink: 'https://mm.example.com/only-one-part' }), 'https')).toBeNull();
  });

  it('returns null when second path segment is not "pl"', () => {
    expect(parseMmLinks(sd({ permalink: 'https://mm.example.com/team/channels/abc' }), 'https')).toBeNull();
  });

  it('returns null for a completely invalid URL', () => {
    expect(parseMmLinks(sd({ permalink: 'not-a-url' }), 'https')).toBeNull();
  });

  it('handles Mattermost mounted under a subpath', () => {
    // Some MM instances are mounted under a subpath, e.g. /chat/.
    const result = parseMmLinks(
      sd({ permalink: 'https://example.org/chat/myteam/pl/post123' }),
      'https',
    );
    expect(result).toEqual({
      channelUrl: 'https://example.org/chat/myteam/channels/general',
      teamUrl: 'https://example.org/chat/myteam',
    });
  });

  it('handles Mattermost mounted under a multi-segment subpath', () => {
    const result = parseMmLinks(
      sd({ permalink: 'https://example.org/apps/chat/myteam/pl/post123' }),
      'mattermost',
    );
    expect(result).toEqual({
      channelUrl: 'mattermost://example.org/apps/chat/myteam/channels/general',
      teamUrl: 'mattermost://example.org/apps/chat/myteam',
    });
  });
});

describe('postPermalink', () => {
  it('builds the documented team form', () => {
    expect(postPermalink('https://mm.example.org/api/v4', 'rijk', 'p1')).toBe(
      'https://mm.example.org/rijk/pl/p1',
    );
  });

  // A DM and a group message belong to no team. `/pl/{id}` is NOT a route:
  // Mattermost's web client reads the first path segment as a team name, finds
  // no team called "pl" and shows its team-not-found error. `/_redirect/pl/{id}`
  // is the route added for this - it resolves the post and rewrites the URL.
  it('routes a team-less message through /_redirect', () => {
    expect(postPermalink('https://mm.example.org/api/v4', null, 'p1')).toBe(
      'https://mm.example.org/_redirect/pl/p1',
    );
  });

  it('keeps a subpath-mounted server intact', () => {
    expect(postPermalink('https://example.org/chat/api/v4', 'rijk', 'p1')).toBe(
      'https://example.org/chat/rijk/pl/p1',
    );
  });

  it('is null without a server or a post', () => {
    expect(postPermalink(null, 'rijk', 'p1')).toBeNull();
    expect(postPermalink('https://mm.example.org/api/v4', 'rijk', '')).toBeNull();
  });
});

describe('mentionUrl', () => {
  it('opens the conversation in the team of the message', () => {
    expect(mentionUrl('https://mm.example.org/chat/rijk/pl/p1', 'sam', 'https')).toBe(
      'https://mm.example.org/chat/rijk/messages/@sam',
    );
  });

  it('is null for a message without a team, which has no team to open it in', () => {
    expect(mentionUrl('https://mm.example.org/_redirect/pl/p1', 'sam', 'https')).toBeNull();
  });
});

describe('mmAvatarUrl', () => {
  it('carries the version as the cache key when there is one', () => {
    expect(mmAvatarUrl('u1', 'a1', 7)).toBe('/api/mm/avatar/u1?v=7&account_id=a1');
  });

  // An empty `v=` busts no cache and only splits it, so it is left out.
  it('omits the version where the caller has none', () => {
    expect(mmAvatarUrl('u1', 'a1')).toBe('/api/mm/avatar/u1?account_id=a1');
    expect(mmAvatarUrl('u1', 'a1', null)).toBe('/api/mm/avatar/u1?account_id=a1');
  });

  it('encodes both ids', () => {
    expect(mmAvatarUrl('u/1', 'a 1')).toBe('/api/mm/avatar/u%2F1?account_id=a%201');
  });
});
