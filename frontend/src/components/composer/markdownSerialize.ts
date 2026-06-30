import type { Editor } from '@tiptap/core';

/**
 * tiptap-markdown serialises text for an HTML target, so markdown-it's
 * escapeHtml turns literal `<`, `>`, `&`, `"` in text nodes into entities
 * (`>` -> `&gt;`). Mattermost wants raw markdown: a `> quote` must arrive as a
 * literal `>` to render as a blockquote, not as `&gt;` (which MM shows as a
 * literal `>`). Decode exactly the four entities the serialiser introduces;
 * `&amp;` last so a genuinely-typed `&gt;` (serialised as `&amp;gt;`)
 * round-trips untouched instead of collapsing to `>`.
 */
export function decodeSerializerEntities(md: string): string {
  return md
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

/** Editor content as Mattermost-ready markdown (serialiser entities decoded). */
export function getEditorMarkdown(editor: Editor): string {
  const md = (editor.storage as unknown as { markdown: { getMarkdown: () => string } })
    .markdown.getMarkdown();
  return decodeSerializerEntities(md);
}
