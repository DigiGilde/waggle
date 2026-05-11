import { describe, expect, it } from 'vitest';

import { emojiFromName } from './emojiLookup';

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
