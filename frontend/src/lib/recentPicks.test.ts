import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { recentChannels, recentMentions } from './recentPicks';

interface Person {
  username: string;
}
interface Channel {
  id: string;
  name: string;
}

const people = (...names: string[]): Person[] => names.map((username) => ({ username }));
// One team's worth of channels, id and slug lined up; the cross-team case
// below builds its own.
const channels = (...names: string[]): Channel[] => names.map((name) => ({ id: name, name }));

describe('recentPicks', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('keeps people and channels in separate lists', () => {
    recentMentions.record('sam');
    recentChannels.record('algemeen');

    expect(localStorage.getItem('waggle:recent-mentions')).toBe('["sam"]');
    expect(localStorage.getItem('waggle:recent-channels-v2')).toBe('["algemeen"]');
    expect(recentMentions.read()).toEqual(['sam']);
    expect(recentChannels.read()).toEqual(['algemeen']);
  });

  it('records most recent first and dedupes', () => {
    recentMentions.record('sam');
    recentMentions.record('noor');
    recentMentions.record('sam');

    expect(recentMentions.read()).toEqual(['sam', 'noor']);
  });

  it('caps the stored list at 20', () => {
    for (let i = 0; i < 25; i += 1) recentMentions.record(`u${i}`);

    const stored = recentMentions.read();
    expect(stored).toHaveLength(20);
    expect(stored[0]).toBe('u24');
  });

  it('ignores an empty key', () => {
    recentMentions.record('');
    expect(recentMentions.read()).toEqual([]);
  });

  it('drops non-strings from a corrupt stored value', () => {
    localStorage.setItem('waggle:recent-mentions', '["sam", 3, null]');
    expect(recentMentions.read()).toEqual(['sam']);
  });

  it('reads an empty list when the stored value is not JSON', () => {
    localStorage.setItem('waggle:recent-mentions', 'not json');
    expect(recentMentions.read()).toEqual([]);
  });

  describe('order (people)', () => {
    it('puts recents first in recency order, then the rest in incoming order', () => {
      recentMentions.record('noor');
      recentMentions.record('sam');

      const ordered = recentMentions.order(people('anne', 'noor', 'bram', 'sam'));

      expect(ordered.map((p) => p.username)).toEqual(['sam', 'noor', 'anne', 'bram']);
    });

    it('ignores a recent that is not in the incoming list', () => {
      recentMentions.record('weg');
      recentMentions.record('sam');

      const ordered = recentMentions.order(people('anne', 'sam'));

      expect(ordered.map((p) => p.username)).toEqual(['sam', 'anne']);
    });

    it('caps at 8 by default and honours an explicit cap', () => {
      const many = people('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j');

      expect(recentMentions.order(many)).toHaveLength(8);
      expect(recentMentions.order(many, 3).map((p) => p.username)).toEqual(['a', 'b', 'c']);
    });

    it('keeps the incoming order when there are no recents', () => {
      const ordered = recentMentions.order(people('anne', 'sam'));
      expect(ordered.map((p) => p.username)).toEqual(['anne', 'sam']);
    });
  });

  describe('order (channels)', () => {
    it('keys on the channel id, so two teams sharing a slug stay separate', () => {
      const here = { id: 'c-here', name: 'random' };
      const there = { id: 'c-there', name: 'random' };
      recentChannels.record(there.id);

      expect(recentChannels.order([here, there]).map((c) => c.id)).toEqual(['c-there', 'c-here']);
    });

    it('orders on the id, not on anything the fetch shows', () => {
      recentChannels.record('random');
      recentChannels.record('devops');

      const ordered = recentChannels.order(channels('algemeen', 'random', 'devops', 'nieuws'));

      expect(ordered.map((c) => c.name)).toEqual(['devops', 'random', 'algemeen', 'nieuws']);
    });

    it('is not influenced by the people list', () => {
      recentMentions.record('devops');

      const ordered = recentChannels.order(channels('algemeen', 'devops'));

      expect(ordered.map((c) => c.name)).toEqual(['algemeen', 'devops']);
    });

    it('ignores a recent channel that is no longer in the incoming list', () => {
      recentChannels.record('verwijderd');
      recentChannels.record('devops');

      const ordered = recentChannels.order(channels('algemeen', 'devops'));

      expect(ordered.map((c) => c.name)).toEqual(['devops', 'algemeen']);
    });

    it('caps at 8 by default', () => {
      const many = channels('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i');
      expect(recentChannels.order(many)).toHaveLength(8);
    });
  });

  describe('localStorage unavailable', () => {
    it('reads an empty list and orders by incoming order', () => {
      recentChannels.record('devops');
      vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
        throw new Error('denied');
      });

      expect(recentChannels.read()).toEqual([]);
      expect(recentChannels.order(channels('algemeen', 'devops')).map((c) => c.name)).toEqual([
        'algemeen',
        'devops',
      ]);
    });

    it('swallows a failing write', () => {
      const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
        throw new Error('quota');
      });

      expect(() => recentMentions.record('sam')).not.toThrow();
      expect(setItem).toHaveBeenCalled();
      expect(recentMentions.read()).toEqual([]);
    });
  });
});
