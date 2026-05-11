import { Extension, InputRule } from '@tiptap/core';

/**
 * ASCII smiley / kaomoji -> Unicode-emoji text expansion. Triggered on the
 * trailing whitespace (space or newline) so the user can still edit a typo
 * before the substitution kicks in.
 *
 * Each entry maps a literal ASCII pattern to a single Unicode emoji.
 * Patterns are matched as a whole word: leading boundary (start of node or
 * preceding whitespace) + the kaomoji + trailing whitespace.
 *
 * Keep the list focused on common, unambiguous patterns. Aggressive
 * substitution (e.g. ":D" inside "asdf:Doc") would surprise the user, so the
 * leading boundary check is essential.
 */
export interface KaomojiEntry {
  pattern: string;
  emoji: string;
}

export const KAOMOJI_MAP: KaomojiEntry[] = [
  // Smileys with explicit "nose" (RFC-2822 style).
  { pattern: ':-)', emoji: '\u{1F642}' }, // slightly smiling
  { pattern: ':-(', emoji: '\u{1F641}' }, // slightly frowning
  { pattern: ':-D', emoji: '\u{1F600}' }, // grinning
  { pattern: ':-P', emoji: '\u{1F61B}' }, // tongue out
  { pattern: ':-p', emoji: '\u{1F61B}' },
  { pattern: ';-)', emoji: '\u{1F609}' }, // winking
  { pattern: ':-/', emoji: '\u{1F615}' }, // confused
  { pattern: ':-\\', emoji: '\u{1F615}' }, // confused (alt)
  { pattern: ':-|', emoji: '\u{1F610}' }, // neutral
  { pattern: ':-O', emoji: '\u{1F62E}' }, // surprised
  { pattern: ':-o', emoji: '\u{1F62E}' },
  { pattern: ':-*', emoji: '\u{1F618}' }, // kissing
  { pattern: ':-X', emoji: '\u{1F910}' }, // zipper-mouth
  { pattern: ':-x', emoji: '\u{1F910}' },
  { pattern: ":'(", emoji: '\u{1F622}' }, // crying
  { pattern: ":'-(", emoji: '\u{1F622}' },
  { pattern: ":')", emoji: '\u{1F602}' }, // tears of joy

  // Same set without the "nose".
  { pattern: ':)', emoji: '\u{1F642}' },
  { pattern: ':(', emoji: '\u{1F641}' },
  { pattern: ':D', emoji: '\u{1F600}' },
  { pattern: ':P', emoji: '\u{1F61B}' },
  { pattern: ':p', emoji: '\u{1F61B}' },
  { pattern: ';)', emoji: '\u{1F609}' },
  { pattern: ';D', emoji: '\u{1F606}' }, // wink + grin
  { pattern: ':/', emoji: '\u{1F615}' },
  { pattern: ':\\', emoji: '\u{1F615}' },
  { pattern: ':|', emoji: '\u{1F610}' },
  { pattern: ':o', emoji: '\u{1F62E}' },
  { pattern: ':O', emoji: '\u{1F62E}' },
  { pattern: ':*', emoji: '\u{1F618}' },
  { pattern: ':X', emoji: '\u{1F910}' },
  { pattern: ':x', emoji: '\u{1F910}' },
  { pattern: 'xD', emoji: '\u{1F606}' }, // grinning squint
  { pattern: 'XD', emoji: '\u{1F606}' },

  // Hearts and "broken heart".
  { pattern: '<3', emoji: '\u{2764}\u{FE0F}' },
  { pattern: '</3', emoji: '\u{1F494}' },

  // Common arrow-like and shrugs.
  { pattern: ':+1:', emoji: '\u{1F44D}' }, // thumbs up shortcut
  { pattern: ':-1:', emoji: '\u{1F44E}' }, // thumbs down shortcut
];

/**
 * Build an InputRule for a single kaomoji-entry. Tiptap fires the rule when
 * the trailing whitespace is typed; we replace [start..pos) (the kaomoji
 * itself) with the Unicode emoji and re-insert the whitespace.
 */
function buildKaomojiRule({ pattern, emoji }: KaomojiEntry): InputRule {
  // Escape regex metacharacters in the literal pattern.
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // (^|\s) ensures a word-boundary-like leading context; the trigger is the
  // trailing whitespace (or newline) typed after the pattern.
  const find = new RegExp(`(^|\\s)${escaped}(\\s)$`);
  return new InputRule({
    find,
    handler: ({ range, match, chain }) => {
      const lead = match[1] ?? '';
      const trail = match[2] ?? '';
      const replacement = `${lead}${emoji}${trail}`;
      // range covers the full match; replace it with the substituted text.
      chain()
        .deleteRange({ from: range.from, to: range.to })
        .insertContent(replacement)
        .run();
    },
  });
}

/**
 * Tiptap extension wrapping all kaomoji input rules. Drop into the editor's
 * extensions array and the rules apply to every paragraph and inline context.
 */
export const KaomojiInputRules = Extension.create({
  name: 'kaomojiInputRules',
  addInputRules() {
    return KAOMOJI_MAP.map(buildKaomojiRule);
  },
});
