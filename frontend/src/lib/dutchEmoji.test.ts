import nl from 'emojibase-data/nl/data.json' with { type: 'json' };
import github from 'emojibase-data/en/shortcodes/github.json' with { type: 'json' };
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dutchEmojiWords } from '../../dutchEmojiPlugin';
import { loadDutchEmoji, searchDutchEmoji } from './dutchEmoji';
import { emojiFromName, searchEmojiWithCustom, type EmojiMatch } from './emojiLookup';

describe('dutchEmojiWords', () => {
  it('keeps the name and the keywords of the emoji Waggle has, and nothing else', () => {
    const data = [
      { hexcode: '1F44D', label: 'duim omhoog', tags: ['+1', 'goed', 'duim omhoog'] },
      { hexcode: '1F1E6', label: 'regionale indicator A' },
    ];
    expect(dutchEmojiWords(data, { '1F44D': '+1' })).toEqual({ '+1': ['duim omhoog', '+1', 'goed'] });
  });

  it('covers nearly every emoji Waggle has', () => {
    const named = Object.keys(dutchEmojiWords(nl, github)).length;
    expect(named).toBeGreaterThan(Object.keys(github).length * 0.95);
  });
});

describe('searchDutchEmoji', () => {
  beforeAll(loadDutchEmoji);

  const found = (query: string) => searchDutchEmoji(query).map((m) => emojiFromName(m.shortcode));

  it.each([
    ['duim', '👍'],
    ['bedankt', '🙏'],
    ['vuur', '🔥'],
    ['hart', '❤️'],
    ['taart', '🥧'],
    ['feest', '🎉'],
    ['zon', '☀️'],
    ['huis', '🏠'],
    ['kat', '🐈'],
    ['nederland', '🇳🇱'],
    ['duitsland', '🇩🇪'],
  ])('puts the emoji meant by "%s" first', (query, emoji) => {
    expect(found(query)[0]).toBe(emoji);
  });

  it('finds 🎉 near the top for "hoera"', () => {
    expect(found('hoera').slice(0, 5)).toContain('🎉');
  });

  it('finds every flag by the word itself', () => {
    expect(found('vlag').length).toBeGreaterThan(200);
  });

  it('ignores case and accents, and takes an underscore or hyphen for a space', () => {
    expect(found('Cafeine')).toContain('☕');
    expect(found('cafeïne')).toContain('☕');
    expect(found('duim_omhoog')[0]).toBe('👍');
    expect(found('duim-omhoog')[0]).toBe('👍');
  });

  it('tells which word matched, and whether it is the whole word', () => {
    expect(searchDutchEmoji('hoera')[0]).toMatchObject({ word: 'hoera', exact: true });
    expect(searchDutchEmoji('bedank')[0]).toMatchObject({ word: 'bedankt', exact: false });
  });

  it('leaves a single letter and a number to the English names', () => {
    expect(found('d')).toEqual([]);
    expect(found('_')).toEqual([]);
    expect(found('15')).toEqual([]);
  });
});

describe('searchEmojiWithCustom with Dutch names', () => {
  beforeAll(loadDutchEmoji);

  const names = (matches: EmojiMatch[]) =>
    matches.map((m) => (m.kind === 'unicode' ? m.entry.shortcode : `custom:${m.name}`));

  it('carries the English shortcode, with the Dutch word beside it', () => {
    const [first] = searchEmojiWithCustom('bedankt', [], 48);
    expect(first).toMatchObject({ kind: 'unicode', entry: { shortcode: 'pray' }, dutch: 'bedankt' });
  });

  it('keeps names that start with the query first, English and the server\'s own', () => {
    const found = names(searchEmojiWithCustom('hand', ['handjeklap'], 48));
    expect(found.indexOf('custom:handjeklap')).toBe(
      found.filter((n) => n.startsWith('hand') && n < 'handjeklap').length,
    );
    expect(found.indexOf('raised_hand')).toBeLessThan(15);
  });

  it('puts a whole Dutch word before a chance hit inside an English name', () => {
    const found = names(searchEmojiWithCustom('hart', [], 48));
    expect(found[0]).toBe('heart');
    expect(found).toContain('bar_chart');
    expect(found.indexOf('bar_chart')).toBeLessThan(10);
  });

  it('shows an emoji once when both languages match', () => {
    const found = names(searchEmojiWithCustom('hand', [], 100));
    expect(new Set(found).size).toBe(found.length);
  });
});

describe('loadDutchEmoji', () => {
  beforeEach(() => void vi.resetModules());

  it('searches in English only until the list is there, and tries again after a failure', async () => {
    const importQuietly = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false);
    vi.doMock('./staleBundle', () => ({ importQuietly }));
    const fresh = await import('./dutchEmoji');
    expect(fresh.searchDutchEmoji('bedankt')).toEqual([]);

    await fresh.loadDutchEmoji();
    expect(fresh.searchDutchEmoji('bedankt')).toEqual([]);

    importQuietly.mockImplementation(async (load?: () => Promise<unknown>) => {
      await load?.();
      return true;
    });
    await Promise.all([fresh.loadDutchEmoji(), fresh.loadDutchEmoji()]);
    expect(importQuietly).toHaveBeenCalledTimes(2);
    expect(fresh.searchDutchEmoji('bedankt')).not.toEqual([]);
    vi.doUnmock('./staleBundle');
  });
});
