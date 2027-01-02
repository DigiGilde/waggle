import { renderSafeMarkdown } from './markdown';

const MAX_LENGTH = 80;

/** How a message starts, as plain text and on one line. */
export function messageSnippet(message: string): string {
  // A space where one block, row or cell ends, or their words would run together.
  const html = renderSafeMarkdown(message.slice(0, 500)).replace(/<br>|<\/(p|li|t[dh]|h\d)>/g, ' $&');
  const text = new DOMParser().parseFromString(html, 'text/html').body.textContent
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 3).trimEnd()}...` : text;
}
