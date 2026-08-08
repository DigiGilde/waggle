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

/**
 * Drop the backslash from a lone escaped tilde.
 *
 * tiptap-markdown escapes every `~` because GFM uses it for strikethrough, but
 * only a doubled `~~` is markdown. A single tilde is Mattermost's channel-link
 * syntax (`~town-square`), and the escape stops MM autolinking it. Runs are
 * matched whole so `\~\~` (a literal `~~`) keeps its escapes.
 */
export function unescapeLoneTilde(md: string): string {
  return md.replace(/(?<!\\)(?:\\~)+/g, (run) => (run.length === 2 ? '~' : run));
}

/** A task-list line: optional indent, a bullet, then `[ ]` or `[x]`. */
const TASK_ITEM = /^\s*[-*+] \[[ xX]\] /;

/**
 * Drop the blank line tiptap-markdown puts between task-list items.
 *
 * That blank line makes it a *loose* list, which Mattermost renders with each
 * item in its own paragraph - extra spacing nobody asked for. The editor emits
 * it unconditionally, so it is never user intent and there is nothing to
 * preserve. Only blank lines with a task item on both sides are removed; a
 * blank line between paragraphs, or between a task item and anything else,
 * stays.
 */
export function tightenTaskLists(md: string): string {
  const lines = md.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const isBlankBetweenTasks =
      lines[i] === '' &&
      out.length > 0 &&
      TASK_ITEM.test(out[out.length - 1]) &&
      TASK_ITEM.test(lines[i + 1] ?? '');
    if (!isBlankBetweenTasks) out.push(lines[i]);
  }
  return out.join('\n');
}

/** Editor content as Mattermost-ready markdown (serialiser entities decoded). */
export function getEditorMarkdown(editor: Editor): string {
  const md = (editor.storage as unknown as { markdown: { getMarkdown: () => string } })
    .markdown.getMarkdown();
  return tightenTaskLists(unescapeLoneTilde(decodeSerializerEntities(md)));
}
