import type { Card, Draft, ScheduledPost } from '../types/api';

const MIN_CHARACTERS = 2;
const EXCERPT_LENGTH = 120;
/** What an excerpt shows of the text before the match. */
const EXCERPT_LEAD = 30;
/** How far an excerpt moves its start to begin on a word. */
const EXCERPT_SNAP = 15;

// A quote left open runs to the end, so that closing it changes nothing.
const TOKEN = /-?"[^"]*(?:"|$)|(?:(?!-")[^\s"])+/g;
const MODIFIER = /^-?(?:from|channel|in|before|after|on|ext):/i;
// A phone types these for a straight quote.
const CURLY_QUOTES = /[\u201c\u201d\u201e\u201f]/g;
const IN_A_WORD = '[\\p{L}\\p{M}\\p{N}]';
const STARTS_IN_A_WORD = new RegExp(`^${IN_A_WORD}`, 'u');
const ENDS_IN_A_WORD = new RegExp(`${IN_A_WORD}$`, 'u');

export interface OwnQuery {
  /** Found anywhere, inside a word too. */
  terms: string[];
  /** Left out as whole words, or as the start of a word when `open`. */
  excluded: { text: string; open: boolean }[];
}

export type OwnMatch = { excerpt: string } & (
  | { kind: 'note'; item: Card }
  | { kind: 'draft'; item: Draft }
  | { kind: 'post'; item: ScheduledPost }
);

export interface OwnContent {
  notes: Card[];
  drafts: Draft[];
  posts: ScheduledPost[];
}

function oneLine(text: string | null | undefined): string {
  return (text ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** Null when there is nothing to match on: too few characters, or a modifier only Mattermost knows. */
export function parseOwnQuery(query: string): OwnQuery | null {
  const parsed: OwnQuery = { terms: [], excluded: [] };
  for (const [token] of query.replace(CURLY_QUOTES, '"').matchAll(TOKEN)) {
    if (MODIFIER.test(token)) return null;
    const bare = token.replace(/^-+/, '');
    const quoted = bare.startsWith('"');
    const text = oneLine(quoted ? bare.slice(1).replace(/"$/, '') : bare.replace(/\*+$/, '')).toLowerCase();
    if (!text) continue;
    if (token.startsWith('-')) parsed.excluded.push({ text, open: !quoted && bare.endsWith('*') });
    else parsed.terms.push(text);
  }
  return [...parsed.terms.join('')].length < MIN_CHARACTERS ? null : parsed;
}

// Whole words, where a wanted term matches anywhere: "-bel" must not hide "belangrijk".
function holdsWords(hay: string, { text, open }: OwnQuery['excluded'][number]): boolean {
  const literal = text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const before = STARTS_IN_A_WORD.test(text) ? `(?<!${IN_A_WORD})` : '';
  const after = !open && ENDS_IN_A_WORD.test(text) ? `(?!${IN_A_WORD})` : '';
  return new RegExp(`${before}${literal}${after}`, 'u').test(hay);
}

export function matchesOwnQuery(text: string | null | undefined, query: OwnQuery): boolean {
  const hay = oneLine(text).toLowerCase();
  return query.terms.every((t) => hay.includes(t)) && !query.excluded.some((e) => holdsWords(hay, e));
}

/** The text on one line, cut around the first place `term` (lower case) occurs. */
export function excerptAround(text: string, term: string): string {
  const line = oneLine(text);
  // Code points, or a cut could fall inside an emoji.
  const chars = [...line];
  if (chars.length <= EXCERPT_LENGTH) return line;

  // Lower case can be longer ("İ"), so the place is counted back into `chars`.
  const offset = line.toLowerCase().indexOf(term);
  let at = 0;
  for (let seen = 0; at < chars.length; at++) {
    seen += chars[at].toLowerCase().length;
    if (seen > offset) break;
  }
  const room = EXCERPT_LENGTH - 2;
  let start = Math.max(0, Math.min(at - EXCERPT_LEAD, chars.length - room));
  const end = start + room;
  if (start > 0) {
    const space = chars.indexOf(' ', start);
    if (space !== -1 && space < at && space - start < EXCERPT_SNAP) start = space + 1;
  }
  const cut = chars.slice(start, end).join('').trim();
  return `${start > 0 ? '…' : ''}${cut}${end < chars.length ? '…' : ''}`;
}

/** Notes, concepts and posts that are not sent, the last changed first. */
export function searchOwnContent(query: string, { notes, drafts, posts }: OwnContent): OwnMatch[] {
  const parsed = parseOwnQuery(query);
  if (!parsed) return [];
  const hit = (text: string | null | undefined) => matchesOwnQuery(text, parsed);
  const excerpt = (text: string | null | undefined) => excerptAround(text ?? '', parsed.terms[0]);
  const found: OwnMatch[] = [
    ...notes.filter((c) => hit(c.notes)).map((item) => ({ kind: 'note' as const, item, excerpt: excerpt(item.notes) })),
    ...drafts.filter((d) => hit(d.content)).map((item) => ({ kind: 'draft' as const, item, excerpt: excerpt(item.content) })),
    ...posts.filter((p) => hit(p.content)).map((item) => ({ kind: 'post' as const, item, excerpt: excerpt(item.content) })),
  ];
  return found.sort((a, b) => Date.parse(b.item.updated_at) - Date.parse(a.item.updated_at));
}
