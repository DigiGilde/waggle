import { describe, expect, it } from 'vitest';

import type { Card } from '../types/api';
import { computeReorderPosition } from './cardReorder';

function makeCard(id: string, position: number): Card {
  return {
    id,
    source: 'mattermost',
    source_id: id,
    track: 'inbox',
    position,
    started_at: null,
    completed_at: null,
    bubble_up_at: null,
    is_bubbled: false,
    viewed_at: null,
    cleanup_status: 'not_applicable',
    cleanup_attempts: 0,
    cleanup_last_error: null,
    cleanup_last_attempt_at: null,
    cleanup_scheduled_at: null,
    source_data: {},
    notes: '',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

/**
 * Apply the computed position and re-sort desc; assert the active card
 * lands at the expected index. Mirrors what the UI shows after the
 * optimistic patch lands and the section is re-partitioned.
 */
function assertLandsAtIndex(
  list: Card[],
  activeId: string,
  overId: string,
  dropPosition: 'before' | 'after',
  expectedIdx: number,
) {
  const newPos = computeReorderPosition({ list, activeId, overId, dropPosition });
  expect(newPos).not.toBeNull();
  const updated = list.map((c) =>
    c.id === activeId ? { ...c, position: newPos! } : c,
  );
  updated.sort((a, b) => b.position - a.position);
  const actualIdx = updated.findIndex((c) => c.id === activeId);
  expect(actualIdx).toBe(expectedIdx);
}

describe('computeReorderPosition', () => {
  it('returns null when active === over', () => {
    const list = [makeCard('a', 200), makeCard('b', 100)];
    expect(
      computeReorderPosition({ list, activeId: 'a', overId: 'a', dropPosition: 'before' }),
    ).toBeNull();
  });

  it('returns null when active id is not in list', () => {
    const list = [makeCard('a', 200), makeCard('b', 100)];
    expect(
      computeReorderPosition({ list, activeId: 'missing', overId: 'a', dropPosition: 'before' }),
    ).toBeNull();
  });

  it('returns null when over id is not in list', () => {
    const list = [makeCard('a', 200), makeCard('b', 100)];
    expect(
      computeReorderPosition({ list, activeId: 'a', overId: 'missing', dropPosition: 'before' }),
    ).toBeNull();
  });

  describe('drop "before" lands ABOVE overCard', () => {
    it('drag down, drop before next-card lands at next-cards old slot but ABOVE it (effectively unchanged for adjacent)', () => {
      // [A, B] -> drag A, drop before B = land above B = stay at index 0.
      const list = [makeCard('A', 200), makeCard('B', 100)];
      assertLandsAtIndex(list, 'A', 'B', 'before', 0);
    });

    it('drag down past one, drop before middle lands above middle', () => {
      // [A, B, C, D] -> drag A, drop before C = land between B and C = index 1.
      const list = [
        makeCard('A', 400),
        makeCard('B', 300),
        makeCard('C', 200),
        makeCard('D', 100),
      ];
      assertLandsAtIndex(list, 'A', 'C', 'before', 1);
    });

    it('drag up, drop before top-card lands at top', () => {
      const list = [
        makeCard('A', 400),
        makeCard('B', 300),
        makeCard('C', 200),
      ];
      assertLandsAtIndex(list, 'C', 'A', 'before', 0);
    });
  });

  describe('drop "after" lands BELOW overCard', () => {
    it('drag down, drop after bottom-card lands at bottom', () => {
      const list = [
        makeCard('A', 300),
        makeCard('B', 200),
        makeCard('C', 100),
      ];
      assertLandsAtIndex(list, 'A', 'C', 'after', 2);
    });

    it('drag up, drop after middle lands at middle', () => {
      // [A, B, C, D] -> drag D, drop after B = between B and C = index 2.
      const list = [
        makeCard('A', 400),
        makeCard('B', 300),
        makeCard('C', 200),
        makeCard('D', 100),
      ];
      assertLandsAtIndex(list, 'D', 'B', 'after', 2);
    });

    it('drag down by one, drop after lands one slot below', () => {
      const list = [makeCard('A', 200), makeCard('B', 100)];
      assertLandsAtIndex(list, 'A', 'B', 'after', 1);
    });
  });

  describe('edge: dense positions fall back gracefully', () => {
    it('drop "after" with consecutive positions still lands at expected index', () => {
      // Positions 100/99/98 - midpoint between 99 and 98 floors to 98.
      // Fallback picks lower-1 (97) so sort still places active below.
      const list = [
        makeCard('A', 100),
        makeCard('B', 99),
        makeCard('C', 98),
      ];
      assertLandsAtIndex(list, 'A', 'C', 'after', 2);
    });

    it('drop "before" with consecutive positions still lands at expected index', () => {
      const list = [
        makeCard('A', 100),
        makeCard('B', 99),
        makeCard('C', 98),
      ];
      assertLandsAtIndex(list, 'C', 'A', 'before', 0);
    });
  });
});
