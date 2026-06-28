import { Extension, InputRule } from '@tiptap/core';
import type { MarkType } from '@tiptap/pm/model';
import { Plugin, type Transaction } from '@tiptap/pm/state';

// Input rule so typing the markdown link syntax `[text](url)` turns into a real
// link mark as you type, instead of staying plain text that the markdown
// serialiser escapes to `\[text\](url)`. tiptap's built-in markInputRule can't
// be reused: it keeps the LAST capture group (the url) as the visible text,
// while a markdown link shows the FIRST group (the text). So we apply the
// replacement ourselves.

// A completed `[text](url)` at the end of the input. The url may not contain
// whitespace or a closing paren.
export const MARKDOWN_LINK_PATTERN = /\[([^\]]+)\]\(([^\s)]+)\)$/;

// Replace [from, to) with `text`, marked as a link to `href`.
export function applyMarkdownLink(
  tr: Transaction,
  link: MarkType,
  from: number,
  to: number,
  text: string,
  href: string,
): void {
  tr.insertText(text, from, to);
  tr.addMark(from, from + text.length, link.create({ href }));
  tr.removeStoredMark(link);
}

// Open an http(s) URL in a new foreground tab. A synthetic anchor click carries
// no modifier keys, so the browser opens it in the foreground; a real
// Cmd/Ctrl+click on the link keeps the held modifier and opens it in the
// background (see openLinkOnClick). rel=noopener severs window.opener.
export function openUrlInNewTab(url: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.click();
}

// ProseMirror handleClick: clicking a link opens it (Obsidian-style) instead of
// placing the cursor. Plain click -> foreground; Cmd/Ctrl+click -> background
// (the browser applies the held modifier). Only http(s) opens, blocking
// javascript:/data: hidden in link markdown. Drag-select a link to edit it.
// Returns true when it handled a link click, false otherwise.
export function openLinkOnClick(event: MouseEvent): boolean {
  const anchor = (event.target as HTMLElement | null)?.closest('a') as HTMLAnchorElement | null;
  if (!anchor || !/^https?:\/\//i.test(anchor.href)) return false;
  event.preventDefault();
  if (event.metaKey || event.ctrlKey) return true; // let the browser background-open
  openUrlInNewTab(anchor.href);
  return true;
}

export const MarkdownLink = Extension.create({
  name: 'markdownLink',
  addInputRules() {
    const link = this.editor.schema.marks.link;
    if (!link) return [];
    return [
      new InputRule({
        find: MARKDOWN_LINK_PATTERN,
        handler: ({ state, range, match }) =>
          applyMarkdownLink(state.tr, link, range.from, range.to, match[1], match[2]),
      }),
    ];
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleClick: (_view, _pos, event) => openLinkOnClick(event),
        },
      }),
    ];
  },
});
