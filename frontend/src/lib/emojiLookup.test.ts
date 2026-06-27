import { describe, expect, it } from 'vitest';

import { customEmojiImageUrl, emojiFromName } from './emojiLookup';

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
