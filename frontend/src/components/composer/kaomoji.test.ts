import { describe, expect, it } from 'vitest';

import { KAOMOJI_MAP, KaomojiInputRules } from './extensions/kaomoji';

/**
 * Pure mapping-shape tests. The InputRule integration lives in tiptap and
 * runs during user-typing in the editor; we cover the substitution semantics
 * with the EmojiSuggest test (which boots a real editor) and reserve this
 * file for fast checks of the lookup-table.
 */

describe('KAOMOJI_MAP', () => {
  it('every entry maps to a non-empty Unicode-string', () => {
    for (const entry of KAOMOJI_MAP) {
      expect(entry.pattern.length).toBeGreaterThan(0);
      expect(entry.emoji.length).toBeGreaterThan(0);
      // The emoji column must contain at least one non-ASCII code-point.
      const hasNonAscii = [...entry.emoji].some((ch) => ch.codePointAt(0)! > 127);
      expect(hasNonAscii, `entry ${entry.pattern} -> ${entry.emoji}`).toBe(true);
    }
  });

  it('contains both nose-and-no-nose variants for the core smileys', () => {
    const patterns = new Set(KAOMOJI_MAP.map((e) => e.pattern));
    for (const core of [':)', ':-)', ':(', ':-(', ':D', ':-D', ':P', ':-P', ';)', ';-)']) {
      expect(patterns.has(core), `missing ${core}`).toBe(true);
    }
  });

  it('contains the popular extras (<3, </3, :|, :o)', () => {
    const patterns = new Set(KAOMOJI_MAP.map((e) => e.pattern));
    for (const extra of ['<3', '</3', ':|', ':-|', ':o', ':O', ':-o', ':-/', ':-*', ':-X']) {
      expect(patterns.has(extra), `missing ${extra}`).toBe(true);
    }
  });

  it('all patterns are unique', () => {
    const patterns = KAOMOJI_MAP.map((e) => e.pattern);
    expect(new Set(patterns).size).toBe(patterns.length);
  });

  it('KaomojiInputRules registers one rule per entry', () => {
    // Build a fake editor stub to invoke addInputRules() without booting the
    // full ProseMirror editor; the rules array length is what we care about.
    const ext = KaomojiInputRules;
    type ExtWithRules = typeof ext & {
      config: { addInputRules?: (this: { editor: unknown; type: unknown }) => unknown[] };
    };
    const extWithRules = ext as ExtWithRules;
    const rules = extWithRules.config.addInputRules?.call({ editor: null, type: null });
    expect(rules).toBeDefined();
    expect(Array.isArray(rules)).toBe(true);
    expect((rules as unknown[]).length).toBe(KAOMOJI_MAP.length);
  });
});
