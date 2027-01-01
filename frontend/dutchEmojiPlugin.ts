import fs from 'node:fs';
import { createRequire } from 'node:module';

import type { Plugin } from 'vite';

interface EmojiData {
  hexcode: string;
  label: string;
  tags?: string[];
}

const FLAG = 'vlag: ';
const MODULE = 'virtual:dutch-emoji';

/** Per English shortcode: the Dutch name, then the Dutch keywords. */
export function dutchEmojiWords(
  data: EmojiData[],
  shortcodes: Record<string, string | string[]>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const { hexcode, label, tags = [] } of data) {
    const names = shortcodes[hexcode];
    if (!names) continue;
    // "vlag: Nederland": the country is the name people type.
    const country = label.startsWith(FLAG) ? [label.slice(FLAG.length), 'vlag'] : [label];
    out[[names].flat()[0]] = [...new Set([...country, ...tags])];
  }
  return out;
}

/** `virtual:dutch-emoji`: the part of emojibase's Dutch data that dutchEmoji.ts searches. */
export function dutchEmojiPlugin(): Plugin {
  const require = createRequire(import.meta.url);
  const read = <T>(file: string): T =>
    JSON.parse(fs.readFileSync(require.resolve(`emojibase-data/${file}.json`), 'utf8')) as T;

  return {
    name: 'waggle-dutch-emoji',
    resolveId: (id) => (id === MODULE ? `\0${MODULE}` : null),
    load(id) {
      if (id !== `\0${MODULE}`) return null;
      const words = dutchEmojiWords(read('nl/data'), read('en/shortcodes/github'));
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(words))});`;
    },
  };
}
