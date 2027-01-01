import emojibaseShortcodes from 'emojibase-data/en/shortcodes/emojibase.json' with { type: 'json' };
import shortcodes from 'emojibase-data/en/shortcodes/github.json' with { type: 'json' };
import iamcalShortcodes from 'emojibase-data/en/shortcodes/iamcal.json' with { type: 'json' };

import { searchDutchEmoji } from './dutchEmoji';

const nameToEmoji = new Map<string, string>();
const emojiToName = new Map<string, string>();

// The datasets key a lone code point without VS-16, and some of those default to
// the text glyph (U+2764 renders as a black heart): add the VS-16 for them.
function emojiFromHex(hex: string): string {
  const codepoints = hex.split('-').map((h) => Number.parseInt(h, 16));
  const emoji = String.fromCodePoint(...codepoints);
  const textDefault = /\p{Extended_Pictographic}/u.test(emoji) && !/\p{Emoji_Presentation}/u.test(emoji);
  return codepoints.length === 1 && textDefault ? `${emoji}\u{FE0F}` : emoji;
}

/** All distinct shortcode -> emoji entries, useful for autocomplete listings. */
export interface EmojiEntry {
  /** Primary shortcode (no surrounding colons), e.g. "smile". */
  shortcode: string;
  /** Unicode emoji, e.g. "\u{1F600}". */
  emoji: string;
  /** All known aliases for this emoji, primary shortcode first. */
  aliases: string[];
}

const allEntries: EmojiEntry[] = [];

for (const [hex, value] of Object.entries(shortcodes as Record<string, string | string[]>)) {
  const emoji = emojiFromHex(hex);
  const names = Array.isArray(value) ? value : [value];
  emojiToName.set(emoji, names[0]);
  for (const name of names) {
    if (!nameToEmoji.has(name)) nameToEmoji.set(name, emoji);
  }
  allEntries.push({ shortcode: names[0], emoji, aliases: names });
}

// Mattermost uses emoji-data names ("thinking_face") that github.json lacks
// ("thinking"). Add the iamcal + emojibase aliases as name->emoji fallbacks;
// the GitHub set keeps priority so allEntries and emojiToName are unchanged.
for (const dataset of [iamcalShortcodes, emojibaseShortcodes]) {
  for (const [hex, value] of Object.entries(dataset as Record<string, string | string[]>)) {
    const emoji = emojiFromHex(hex);
    const names = Array.isArray(value) ? value : [value];
    for (const name of names) {
      if (!nameToEmoji.has(name)) nameToEmoji.set(name, emoji);
    }
  }
}

/** Mattermost / Slack-style skin-tone modifier names mapped to Unicode codepoints. */
const SKIN_TONE_MODIFIERS: Record<string, string> = {
  light_skin_tone: '\u{1F3FB}',
  medium_light_skin_tone: '\u{1F3FC}',
  medium_skin_tone: '\u{1F3FD}',
  medium_dark_skin_tone: '\u{1F3FE}',
  dark_skin_tone: '\u{1F3FF}',
};

/** Pre-sorted longest-first so `medium_light_skin_tone` matches before `light_skin_tone`. */
const SKIN_TONE_SUFFIXES = Object.keys(SKIN_TONE_MODIFIERS).sort((a, b) => b.length - a.length);

export function emojiFromName(name: string): string {
  const direct = nameToEmoji.get(name);
  if (direct) return direct;

  // Bare skin-tone modifier (Mattermost reaction can be just the modifier).
  const bareTone = SKIN_TONE_MODIFIERS[name];
  if (bareTone) return bareTone;

  // Compound name: "<base>_<skin_tone>", e.g. "wave_medium_light_skin_tone".
  // The github.json dataset doesn't include these, so we synthesize the
  // emoji by combining the base emoji's codepoints with the skin-tone
  // modifier codepoint (RGI emoji sequence). Variation Selector-16 is
  // skipped if the base emoji already includes one - skin tone replaces it.
  for (const suffix of SKIN_TONE_SUFFIXES) {
    const sep = `_${suffix}`;
    if (name.endsWith(sep)) {
      const base = name.slice(0, -sep.length);
      const baseEmoji = nameToEmoji.get(base);
      if (baseEmoji) {
        const tone = SKIN_TONE_MODIFIERS[suffix];
        // Strip any trailing VS-16 (U+FE0F) on the base before appending the
        // tone modifier - skin-tone emoji sequences don't include VS-16.
        const stripped = baseEmoji.replace(/️$/, '');
        return stripped + tone;
      }
    }
  }

  return `:${name}:`;
}

export function nameFromEmoji(emoji: string): string | undefined {
  return emojiToName.get(emoji);
}

const emojiToMattermostName = new Map<string, string>();
const mattermostNameToEmoji = new Map<string, string>();
for (const [hex, value] of Object.entries(iamcalShortcodes as Record<string, string | string[]>)) {
  const names = Array.isArray(value) ? value : [value];
  emojiToMattermostName.set(emojiFromHex(hex), names[0]);
  for (const name of names) mattermostNameToEmoji.set(name, emojiFromHex(hex));
}

/**
 * The name to send Mattermost for a unicode emoji. Mattermost refuses a status
 * with a name it does not know, and it knows the iamcal names: of the GitHub
 * ones it lacks 163, such as `facepalm` (`face_palm`).
 */
export function mattermostEmojiName(picked: { name: string; unicode: string | null }): string {
  return (picked.unicode && emojiToMattermostName.get(picked.unicode)) || picked.name;
}

/** {@link emojiFromName} for a name from Mattermost: a few, such as `email`, are
 * another emoji at GitHub. */
export function emojiFromMattermostName(name: string): string {
  return mattermostNameToEmoji.get(name) ?? emojiFromName(name);
}

/** Whether `name` is not a unicode emoji, so one a server made itself. */
export function isCustomEmojiName(name: string): boolean {
  return emojiFromName(name) === `:${name}:`;
}

/**
 * Returns all emoji entries (one per emoji), primary shortcode first.
 * Used by the composer's `:shortcode:` autocomplete to filter candidates.
 */
export function getAllEmojiEntries(): readonly EmojiEntry[] {
  return allEntries;
}

// Proxy URL for a custom (server-hosted) Mattermost emoji image. Used when
// emojiFromName() returns the ":name:" fallback (i.e. not a Unicode emoji).
export function customEmojiImageUrl(name: string, accountId: string): string {
  return `/api/mm/emoji/name/${encodeURIComponent(name)}?account_id=${encodeURIComponent(accountId)}`;
}

/**
 * Filter entries by substring match against any alias. Case-insensitive,
 * results sorted with prefix-matches first then alphabetical-by-shortcode.
 * Returns at most `limit` entries.
 */
export function searchEmojiByShortcode(query: string, limit = 10): EmojiEntry[] {
  const q = query.toLowerCase();
  if (!q) return [];
  const prefix: EmojiEntry[] = [];
  const substring: EmojiEntry[] = [];
  for (const entry of allEntries) {
    let matchedPrefix = false;
    let matchedSubstring = false;
    for (const alias of entry.aliases) {
      const a = alias.toLowerCase();
      if (a.startsWith(q)) {
        matchedPrefix = true;
        break;
      }
      if (a.includes(q)) {
        matchedSubstring = true;
      }
    }
    if (matchedPrefix) prefix.push(entry);
    else if (matchedSubstring) substring.push(entry);
    if (prefix.length >= limit) break;
  }
  prefix.sort((a, b) => a.shortcode.localeCompare(b.shortcode));
  substring.sort((a, b) => a.shortcode.localeCompare(b.shortcode));
  return [...prefix, ...substring].slice(0, limit);
}

/** A row of {@link searchEmojiWithCustom}: a unicode emoji or a server's custom one.
 *  `dutch` is the Dutch word it was found by, when that is why it is here. */
export type EmojiMatch =
  | { kind: 'unicode'; entry: EmojiEntry; dutch?: string }
  | { kind: 'custom'; name: string };

const entryByShortcode = new Map(allEntries.map((entry) => [entry.shortcode, entry]));

// Common words such as "hand" are a keyword of dozens of emoji, which would bury
// the names that merely contain the query, a server's own emoji among them.
const MAX_DUTCH_BEFORE_SUBSTRINGS = 5;

function matchKey(m: EmojiMatch): string {
  return m.kind === 'unicode' ? m.entry.shortcode : m.name;
}

function uniqueKey(m: EmojiMatch): string {
  return `${m.kind}:${matchKey(m)}`;
}

function mergeSorted(a: EmojiMatch[], b: EmojiMatch[]): EmojiMatch[] {
  const out: EmojiMatch[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    out.push(matchKey(a[i]).localeCompare(matchKey(b[j])) <= 0 ? a[i++] : b[j++]);
  }
  return [...out, ...a.slice(i), ...b.slice(j)];
}

/**
 * {@link searchEmojiByShortcode} with `customNames` ranked in: prefix matches
 * first, then substring matches, each group alphabetical across both kinds.
 * A custom name equal to a unicode shortcode is a different emoji; both stay,
 * the unicode one first. Dutch names and keywords come in between: the best whole
 * words before the substring matches, the rest after them.
 */
export function searchEmojiWithCustom(
  query: string,
  customNames: readonly string[],
  limit = 10,
): EmojiMatch[] {
  const q = query.toLowerCase();
  if (!q) return [];
  const unicodePrefix: EmojiMatch[] = [];
  const unicodeSubstring: EmojiMatch[] = [];
  for (const entry of searchEmojiByShortcode(q, limit)) {
    const isPrefix = entry.aliases.some((a) => a.toLowerCase().startsWith(q));
    (isPrefix ? unicodePrefix : unicodeSubstring).push({ kind: 'unicode', entry });
  }
  const customPrefix: EmojiMatch[] = [];
  const customSubstring: EmojiMatch[] = [];
  for (const name of [...customNames].sort((a, b) => a.localeCompare(b))) {
    const n = name.toLowerCase();
    if (n.startsWith(q)) customPrefix.push({ kind: 'custom', name });
    else if (n.includes(q)) customSubstring.push({ kind: 'custom', name });
  }
  const prefix = mergeSorted(unicodePrefix, customPrefix);
  const inPrefix = new Set(prefix.map(uniqueKey));
  const dutchWhole: EmojiMatch[] = [];
  const dutchRest: EmojiMatch[] = [];
  for (const { shortcode, word, exact } of searchDutchEmoji(query)) {
    const entry = entryByShortcode.get(shortcode);
    if (!entry) continue;
    const match: EmojiMatch = { kind: 'unicode', entry, dutch: word };
    if (inPrefix.has(uniqueKey(match))) continue;
    (exact && dutchWhole.length < MAX_DUTCH_BEFORE_SUBSTRINGS ? dutchWhole : dutchRest).push(match);
  }
  const substring = mergeSorted(unicodeSubstring, customSubstring);
  const seen = new Set<string>();
  return [...prefix, ...dutchWhole, ...substring, ...dutchRest]
    .filter((m) => !seen.has(uniqueKey(m)) && seen.add(uniqueKey(m)))
    .slice(0, limit);
}
