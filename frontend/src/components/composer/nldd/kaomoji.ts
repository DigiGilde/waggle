/**
 * ASCII smiley / kaomoji -> Unicode-emoji text expansion.
 *
 * Just the data; the editor extension that applies it lives in
 * WaggleTextEditor.ts, and the emoji typeahead offers these alongside the
 * shortcodes.
 *
 * Common, unambiguous patterns only: the expansion rule checks nothing but a
 * word boundary before the pattern, so a loose entry would fire mid-word.
 */
export interface KaomojiEntry {
  pattern: string;
  emoji: string;
}

export const KAOMOJI_MAP: KaomojiEntry[] = [
  // Smileys with an explicit nose.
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

  // Thumbs shortcodes.
  { pattern: ':+1:', emoji: '\u{1F44D}' }, // thumbs up shortcut
  { pattern: ':-1:', emoji: '\u{1F44E}' }, // thumbs down shortcut
];
