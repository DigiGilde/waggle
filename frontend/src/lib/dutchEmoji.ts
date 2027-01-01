/** Dutch names and keywords to find an emoji by. They only search: what goes to
 *  Mattermost is the emoji or its English shortcode. */
import { shallowRef } from 'vue';

import { POPULAR_EMOJI } from './popularEmoji';
import { importQuietly } from './staleBundle';

export interface DutchEmojiMatch {
  shortcode: string;
  /** The name or keyword that matched. */
  word: string;
  /** The query is that whole word, not just the start of it. */
  exact: boolean;
}

interface Term {
  word: string;
  folded: string;
}

interface DutchEmoji {
  shortcode: string;
  label: Term;
  tags: Term[];
}

const MIN_QUERY = 2;

const index = shallowRef<DutchEmoji[]>([]);
let loading: Promise<void> | null = null;

// `_` and `-` count as a space: a space would end the editor's `:` list.
function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim();
}

function toTerm(word: string): Term {
  return { word, folded: fold(word) };
}

/** Never rejects. Search is in English only until this is done. A failed load
 *  is tried again on the next call. */
export function loadDutchEmoji(): Promise<void> {
  loading ??= importQuietly(async () => {
    const { default: words } = await import('virtual:dutch-emoji');
    index.value = Object.entries(words).map(([shortcode, [label, ...tags]]) => ({
      shortcode,
      label: toTerm(label),
      tags: tags.map(toTerm),
    }));
  }).then((loaded) => {
    if (!loaded) loading = null;
  });
  return loading;
}

const startsAWord = (term: Term, q: string): boolean => ` ${term.folded}`.includes(` ${q}`);

const popularity = new Map(POPULAR_EMOJI.map((shortcode, at) => [shortcode, at]));

/** The lower the rank, the better the match. From 4 on it is only the start of a word. */
function rank({ shortcode, label, tags }: DutchEmoji, q: string): { rank: number; term: Term } | null {
  const inLabel = startsAWord(label, q);
  const whole = [label, ...tags].find((t) => t.folded === q);
  if (whole) {
    // Before the exact name: "hart" is the name of the organ, not of the red heart.
    if (inLabel && popularity.has(shortcode)) return { rank: 0, term: whole };
    if (whole === label) return { rank: 1, term: whole };
    return { rank: inLabel ? 2 : 3, term: whole };
  }
  if (inLabel) return { rank: 4, term: label };
  const partial = tags.find((t) => startsAWord(t, q));
  return partial ? { rank: 5, term: partial } : null;
}

const usage = (shortcode: string): number => popularity.get(shortcode) ?? POPULAR_EMOJI.length;

/** Best match first, and among equals the emoji people use most. */
export function searchDutchEmoji(query: string): DutchEmojiMatch[] {
  const q = fold(query);
  // A bare number is more often a time than a keyword.
  if (q.length < MIN_QUERY || !/\p{L}/u.test(q)) return [];
  return index.value
    .flatMap((emoji) => {
      const hit = rank(emoji, q);
      return hit ? [{ ...hit, shortcode: emoji.shortcode }] : [];
    })
    .sort((a, b) => a.rank - b.rank || usage(a.shortcode) - usage(b.shortcode))
    .map(({ shortcode, rank: r, term }) => ({ shortcode, word: term.word, exact: r < 4 }));
}
