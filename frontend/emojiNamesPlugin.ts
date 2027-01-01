import fs from 'node:fs';
import { createRequire } from 'node:module';

import type { Plugin } from 'vite';

type Names = Record<string, string | string[]>;

const SHORTCODES = 'emojibase-data/en/shortcodes';
const listOf = (names: string | string[]): string[] => (Array.isArray(names) ? names : [names]);

/**
 * The names in `fallback` that none of `known` has. Names per skin tone
 * (`wave_tone1`) go too: Mattermost writes `wave_light_skin_tone`, which
 * emojiLookup.ts puts together itself.
 */
export function namesToAdd(fallback: Names, known: Names[]): Names {
  const have = new Set(known.flatMap((names) => Object.values(names).flatMap(listOf)));
  const out: Names = {};
  for (const [hex, names] of Object.entries(fallback)) {
    const added = listOf(names).filter((name) => !have.has(name) && !/_tone[1-5](_|-|$)/.test(name));
    if (added.length > 0) out[hex] = added;
  }
  return out;
}

/** Ship only the part of the emojibase list that emojiLookup.ts gets to use. */
export function emojiNamesPlugin(): Plugin {
  const require = createRequire(import.meta.url);
  const read = (name: string): Names =>
    JSON.parse(fs.readFileSync(require.resolve(`${SHORTCODES}/${name}.json`), 'utf8')) as Names;

  return {
    name: 'waggle-emoji-names',
    enforce: 'pre',
    transform(_code, id) {
      if (!id.endsWith(`${SHORTCODES}/emojibase.json`)) return null;
      return JSON.stringify(namesToAdd(read('emojibase'), [read('github'), read('iamcal')]));
    },
  };
}
