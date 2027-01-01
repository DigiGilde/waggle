import emojibase from 'emojibase-data/en/shortcodes/emojibase.json' with { type: 'json' };
import github from 'emojibase-data/en/shortcodes/github.json' with { type: 'json' };
import iamcal from 'emojibase-data/en/shortcodes/iamcal.json' with { type: 'json' };
import { describe, expect, it } from 'vitest';

import { namesToAdd } from '../../emojiNamesPlugin';

const names = (list: Record<string, string | string[]>) => Object.values(list).flat();

describe('namesToAdd', () => {
  it('drops known names and names per skin tone, and keeps the rest', () => {
    const fallback = { '1F44B': ['wave', 'hand_waving'], '1F44B-1F3FB': 'wave_tone1', '2600': 'sun' };
    expect(namesToAdd(fallback, [{ '1F44B': 'wave' }])).toEqual({
      '1F44B': ['hand_waving'],
      '2600': ['sun'],
    });
  });

  it('loses no other name from the real lists', () => {
    const added = namesToAdd(emojibase, [github, iamcal]);
    const shipped = new Set([github, iamcal, added].flatMap(names));
    const lost = names(emojibase).filter((name) => !shipped.has(name));
    expect(names(added).length).toBeGreaterThan(500);
    expect(lost.length).toBeGreaterThan(1000);
    expect(lost.filter((name) => !/_tone[1-5]/.test(name))).toEqual([]);
  });
});
