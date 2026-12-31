import { describe, expect, it } from 'vitest';

import {
  customEmojiImageUrl,
  emojiFromMattermostName,
  emojiFromName,
  getAllEmojiEntries,
  isCustomEmojiName,
  mattermostEmojiName,
  nameFromEmoji,
  searchEmojiByShortcode,
  searchEmojiWithCustom,
  type EmojiMatch,
} from './emojiLookup';

describe('emojiFromName', () => {
  it('returns the unicode emoji for a known shortcode', () => {
    expect(emojiFromName('+1')).toBe('\u{1F44D}');
  });

  it('returns the bare skin-tone modifier for the modifier name itself', () => {
    expect(emojiFromName('medium_light_skin_tone')).toBe('\u{1F3FC}');
    expect(emojiFromName('light_skin_tone')).toBe('\u{1F3FB}');
    expect(emojiFromName('dark_skin_tone')).toBe('\u{1F3FF}');
  });

  it('synthesizes a compound emoji for "<base>_<skin_tone>"', () => {
    // wave + medium_light = waving hand 🏼
    expect(emojiFromName('wave_medium_light_skin_tone')).toBe('\u{1F44B}\u{1F3FC}');
    // +1 + light = thumbs-up with light skin tone
    expect(emojiFromName('+1_light_skin_tone')).toBe('\u{1F44D}\u{1F3FB}');
  });

  it('resolves Mattermost-style shortcodes absent from the github set', () => {
    expect(emojiFromName('thinking_face')).toBe('\u{1F914}');
    expect(emojiFromName('rolling_on_the_floor_laughing')).toBe('\u{1F923}');
    expect(emojiFromName('face_with_rolling_eyes')).toBe('\u{1F644}');
  });

  it('still resolves the github primary shortcode for the same emoji', () => {
    expect(emojiFromName('thinking')).toBe('\u{1F914}');
  });

  it('adds VS-16 to a lone code point whose default is the text glyph', () => {
    expect(emojiFromName('heart')).toBe('\u{2764}\u{FE0F}');
    expect(emojiFromName('sunny')).toBe('\u{2600}\u{FE0F}');
    expect(nameFromEmoji('\u{2764}\u{FE0F}')).toBe('heart');
    // Already emoji-style, or a sequence that carries its own VS-16: unchanged.
    expect(emojiFromName('tada')).toBe('\u{1F389}');
    expect(emojiFromName('heart_on_fire')).toBe('\u{2764}\u{FE0F}\u{200D}\u{1F525}');
    // A skin tone replaces VS-16.
    expect(emojiFromName('point_up_light_skin_tone')).toBe('\u{261D}\u{1F3FB}');
  });

  it('falls back to :name: for truly unknown shortcodes', () => {
    expect(emojiFromName('totally_made_up_emoji')).toBe(':totally_made_up_emoji:');
  });

  it('matches longest skin-tone suffix first (medium_light before light)', () => {
    // If we matched "light_skin_tone" first, "medium" would be the base which
    // doesn't exist as a shortcode. Has to match the full "medium_light"
    // suffix to get the synthesis right.
    const result = emojiFromName('wave_medium_light_skin_tone');
    expect(result).toBe('\u{1F44B}\u{1F3FC}');
  });
});

describe('customEmojiImageUrl', () => {
  it('builds the proxy URL with encoded name + account', () => {
    expect(customEmojiImageUrl('partyparrot', 'acc-1')).toBe(
      '/api/mm/emoji/name/partyparrot?account_id=acc-1',
    );
  });
  it('url-encodes the name', () => {
    expect(customEmojiImageUrl('a+b', 'acc-1')).toBe(
      '/api/mm/emoji/name/a%2Bb?account_id=acc-1',
    );
  });
});

describe('searchEmojiWithCustom', () => {
  const custom = ['waggle', 'shipit', 'partyparrot'];
  const keys = (matches: EmojiMatch[]) =>
    matches.map((m) => (m.kind === 'unicode' ? m.entry.shortcode : `custom:${m.name}`));

  it('sorts a custom prefix hit among the unicode prefix hits, before the substring ones', () => {
    const found = keys(searchEmojiWithCustom('par', custom, 48));
    const at = found.indexOf('custom:partyparrot');
    expect(found.slice(at - 2, at + 2)).toEqual([
      'partly_sunny',
      'partying_face',
      'custom:partyparrot',
      'department_store',
    ]);
  });

  it('puts a custom substring hit after every prefix hit, alphabetically among the others', () => {
    expect(keys(searchEmojiWithCustom('ship', custom, 48))).toEqual([
      'ship',
      'custom:shipit',
      'passenger_ship',
      'place_of_worship',
    ]);
    expect(keys(searchEmojiWithCustom('ggl', custom, 48))).toEqual([
      'goggles',
      'juggling_person',
      'man_juggling',
      'custom:waggle',
      'woman_juggling',
    ]);
  });

  it('keeps the unicode ranking when there are no custom emoji', () => {
    const unicode = searchEmojiByShortcode('par', 48).map((e) => e.shortcode);
    expect(keys(searchEmojiWithCustom('par', [], 48))).toEqual(unicode);
  });

  it('ignores case, in the query and in a custom name', () => {
    expect(keys(searchEmojiWithCustom('SHIP', ['ShipIt'], 48))).toContain('custom:ShipIt');
    expect(keys(searchEmojiWithCustom('PAR', custom, 48))).toEqual(
      keys(searchEmojiWithCustom('par', custom, 48)),
    );
  });

  it('keeps a custom emoji named like a unicode one, the unicode one first', () => {
    expect(keys(searchEmojiWithCustom('rocket', ['rocket'], 48))).toEqual(['rocket', 'custom:rocket']);
  });

  it('cuts at the limit, across both kinds', () => {
    expect(keys(searchEmojiWithCustom('ship', custom, 2))).toEqual(['ship', 'custom:shipit']);
  });

  it('finds nothing for an empty query', () => {
    expect(searchEmojiWithCustom('', custom, 48)).toEqual([]);
  });
});

describe('mattermostEmojiName', () => {
  it('uses the name Mattermost knows', () => {
    expect(mattermostEmojiName({ name: 'facepalm', unicode: emojiFromName('facepalm') })).toBe('face_palm');
    expect(mattermostEmojiName({ name: 'palm_tree', unicode: '🌴' })).toBe('palm_tree');
  });

  it('comes back as the emoji that was picked', () => {
    const wrong = getAllEmojiEntries().filter(
      ({ shortcode, emoji }) =>
        emojiFromMattermostName(mattermostEmojiName({ name: shortcode, unicode: emoji })) !== emoji,
    );
    expect(wrong).toEqual([]);
  });

  it('keeps the name of a custom emoji', () => {
    expect(mattermostEmojiName({ name: 'waggle_bij', unicode: null })).toBe('waggle_bij');
    expect(isCustomEmojiName('waggle_bij')).toBe(true);
    expect(isCustomEmojiName('face_palm')).toBe(false);
  });
});
