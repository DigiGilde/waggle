import { describe, expect, it } from 'vitest';

import { messageSnippet } from './messageSnippet';

describe('messageSnippet', () => {
  it.each([
    ['**Vet** en `code` met een [link](https://example.com)', 'Vet en code met een link'],
    ['# Kop\n\nEerste alinea\ntweede regel', 'Kop Eerste alinea tweede regel'],
    ['- een\n- twee', 'een twee'],
    ['| a | b |\n|---|---|\n| 1 | 2 |', 'a b 1 2'],
    ['@sam kijk even 👀', '@sam kijk even 👀'],
    ['5 < 6 & 7 > 3', '5 < 6 & 7 > 3'],
    ['   ', ''],
    ['', ''],
  ])('reads %j as plain text on one line', (message, snippet) => {
    expect(messageSnippet(message)).toBe(snippet);
  });

  it('cuts off a long one', () => {
    const snippet = messageSnippet('woord '.repeat(200));
    expect(snippet).toHaveLength(80);
    expect(snippet.endsWith('...')).toBe(true);
    expect(messageSnippet('a'.repeat(80))).toBe('a'.repeat(80));
  });
});
