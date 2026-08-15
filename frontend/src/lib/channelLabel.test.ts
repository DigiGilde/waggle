import {
  channelTargetFromContent,
  channelTargetFromPost,
  channelTargetLabel,
  channelTargetParts,
} from './channelLabel';
import type { CardContent } from '../types/api';

function content(partial: Partial<CardContent>): CardContent {
  return partial as CardContent;
}

describe('channelTargetFromContent', () => {
  it('returns null without content and without a slug', () => {
    expect(channelTargetFromContent(null, '')).toBeNull();
  });

  it('names a direct message after its author, keeping the @ username sigil', () => {
    expect(
      channelTargetFromContent(content({ channel_type: 'D', author_username: 'noor' }), 'x__y'),
    ).toEqual({ kind: 'dm', name: '@noor' });
  });

  it('leaves the name empty when a direct message has no author', () => {
    expect(channelTargetFromContent(content({ channel_type: 'D' }), 'x__y')).toEqual({
      kind: 'dm',
      name: '',
    });
  });

  it('uses the display name for a group', () => {
    expect(
      channelTargetFromContent(content({ channel_type: 'G', channel_display_name: 'Drie' }), 'gm1'),
    ).toEqual({ kind: 'group', name: 'Drie' });
  });

  it('leaves the name empty when a group has no display name', () => {
    expect(channelTargetFromContent(content({ channel_type: 'G' }), 'gm1')).toEqual({
      kind: 'group',
      name: '',
    });
  });

  it('names an open channel without a sigil', () => {
    expect(
      channelTargetFromContent(
        content({ channel_type: 'O', channel_display_name: 'Algemeen' }),
        'algemeen',
      ),
    ).toEqual({ kind: 'channel', name: 'Algemeen' });
  });

  // The content query is a round trip; the slug is on the card from the start,
  // so a composer or an outbox row names its channel before the content lands.
  it('falls back to the card slug while the content is missing', () => {
    expect(channelTargetFromContent(null, 'algemeen')).toEqual({
      kind: 'channel',
      name: 'algemeen',
    });
  });

  it('falls back to the card slug when the content carries no display name', () => {
    expect(channelTargetFromContent(content({ channel_type: 'O' }), 'algemeen')).toEqual({
      kind: 'channel',
      name: 'algemeen',
    });
  });

  it('returns null when a channel has neither name', () => {
    expect(channelTargetFromContent(content({ channel_type: 'O' }), '')).toBeNull();
  });
});

describe('channelTargetFromPost', () => {
  it('never returns null - an outgoing post always has a destination', () => {
    expect(channelTargetFromPost({})).toEqual({ kind: 'channel', name: '' });
  });

  it('names a DM post after its stored display name', () => {
    expect(channelTargetFromPost({ channel_type: 'D', channel_display_name: 'Noor' })).toEqual({
      kind: 'dm',
      name: 'Noor',
    });
  });

  it('names a group post after its stored display name', () => {
    expect(channelTargetFromPost({ channel_type: 'G', channel_display_name: 'Standup-club' })).toEqual({
      kind: 'group',
      name: 'Standup-club',
    });
  });

  it('folds the team display name into a channel post', () => {
    expect(
      channelTargetFromPost({
        channel_type: 'O',
        channel_display_name: 'Town Square',
        team_display_name: 'Dev',
      }),
    ).toEqual({ kind: 'channel', name: 'Town Square · Dev' });
  });

  it('omits the team separator when there is no channel name to attach it to', () => {
    expect(channelTargetFromPost({ channel_type: 'O', team_display_name: 'Dev' })).toEqual({
      kind: 'channel',
      name: '',
    });
  });
});

describe('channelTargetParts', () => {
  it('returns null without a target', () => {
    expect(channelTargetParts(null)).toBeNull();
  });

  it('gives a channel a mid-sentence lead', () => {
    expect(channelTargetParts({ kind: 'channel', name: 'Town Square' })).toEqual({
      lead: 'in kanaal',
      name: 'Town Square',
    });
  });

  it('gives a group conversation its own lead', () => {
    expect(channelTargetParts({ kind: 'group', name: 'Standup-club' })).toEqual({
      lead: 'in groepsgesprek',
      name: 'Standup-club',
    });
  });

  it('gives a DM the bare preposition', () => {
    expect(channelTargetParts({ kind: 'dm', name: '@noor' })).toEqual({
      lead: 'aan',
      name: '@noor',
    });
  });

  it('fills in a generic name for an unnamed DM - "aan" alone reads as unfinished', () => {
    expect(channelTargetParts({ kind: 'dm', name: '' })).toEqual({ lead: 'aan', name: 'iemand' });
  });
});

describe('channelTargetLabel', () => {
  it('returns null without a target', () => {
    expect(channelTargetLabel(null)).toBeNull();
  });

  it('prefixes a channel name with the word "kanaal"', () => {
    expect(channelTargetLabel({ kind: 'channel', name: 'Town Square' })).toBe('kanaal Town Square');
  });

  it('prefixes a group name with the word "groepsgesprek"', () => {
    expect(channelTargetLabel({ kind: 'group', name: 'Standup-club' })).toBe(
      'groepsgesprek Standup-club',
    );
  });

  it('leaves a DM name as-is (it already carries its own sigil)', () => {
    expect(channelTargetLabel({ kind: 'dm', name: '@noor' })).toBe('@noor');
  });

  it('falls back to a generic word for an unnamed channel', () => {
    expect(channelTargetLabel({ kind: 'channel', name: '' })).toBe('kanaal');
  });

  it('falls back to a generic word for an unnamed group', () => {
    expect(channelTargetLabel({ kind: 'group', name: '' })).toBe('groepsgesprek');
  });

  it('falls back to a generic phrase for an unnamed DM', () => {
    expect(channelTargetLabel({ kind: 'dm', name: '' })).toBe('Direct bericht');
  });
});
