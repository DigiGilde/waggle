import { Extension, InputRule } from '@tiptap/core';
import HardBreak from '@tiptap/extension-hard-break';
import Highlight from '@tiptap/extension-highlight';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import { Plugin, Selection } from '@tiptap/pm/state';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from 'tiptap-markdown';

import { EmojiSuggest } from './extensions/emojiSuggest';
import { KaomojiInputRules } from './extensions/kaomoji';
import { MarkdownLink } from './extensions/markdownLink';

/**
 * Override `tiptap-markdown`'s default HardBreak serializer. Upstream emits
 * `\\\n` (CommonMark backslash hard-break), which Mattermost's parser does
 * not interpret - users see a literal `\` at the end of every line in
 * multi-line replies (shift+enter, pasted multi-line text, drafts reloaded
 * with single newlines). A plain `\n` round-trips through Mattermost's
 * `breaks: true` markdown-it config and renders identically without the
 * artefact. Trailing hard-breaks at the end of a paragraph are still
 * skipped (matching upstream).
 */
const MmFriendlyHardBreak = HardBreak.extend({
  addStorage() {
    return {
      markdown: {
        serialize(
          state: { write: (s: string) => void; inTable?: boolean },
          node: { type: { name: string } },
          parent: { childCount: number; child: (i: number) => { type: { name: string } } },
          index: number,
        ) {
          for (let i = index + 1; i < parent.childCount; i++) {
            if (parent.child(i).type.name !== node.type.name) {
              state.write(state.inTable ? '<br>' : '\n');
              return;
            }
          }
        },
        parse: {},
      },
    };
  },
});

// Tiptap's Link marks itself inclusive when autolink is on, so typing right
// after a link keeps extending it - you get stuck inside the link. Force it
// non-inclusive (autolink for bare URLs still works) so the caret leaves the
// link as soon as you type past its edge.
const NonInclusiveLink = Link.extend({
  inclusive() {
    return false;
  },
});

// After deleting everything (Ctrl+A then Backspace) ProseMirror can leave a
// non-collapsed selection over the now-empty doc, which the browser paints as a
// stray vertical "pipe" until you type. Collapse it back to a plain caret.
// (Mirrors par-dpia-form's CollapseEmptySelection.)
const CollapseEmptySelection = Extension.create({
  name: 'collapseEmptySelection',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction(transactions, _oldState, newState) {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          if (!newState.selection.empty && newState.doc.textContent.length === 0) {
            return newState.tr.setSelection(Selection.atStart(newState.doc));
          }
          return null;
        },
      }),
    ];
  },
});

/**
 * Input-rule: "[ ] " or "[x] " at the start of a paragraph → convert to a
 * TaskList. When already inside a taskItem, Enter handles item-splitting; no
 * need for this rule there.
 */
const TaskListInputRule = Extension.create({
  name: 'taskListInputRule',
  addInputRules() {
    return [
      new InputRule({
        find: /^\[([ x])\]\s$/,
        handler: ({ range, match, state, chain }) => {
          const checked = match[1] === 'x';
          const $from = state.selection.$from;
          for (let d = $from.depth; d >= 0; d--) {
            if ($from.node(d).type.name === 'taskItem') return null;
          }
          chain()
            .deleteRange(range)
            .toggleTaskList()
            .updateAttributes('taskItem', { checked })
            .run();
          return null;
        },
      }),
    ];
  },
});

export interface BuildExtensionsOptions {
  placeholder?: string;
  /** Treat single newlines in source markdown as hard breaks on parse (MM
   * dialect, matches markdown-it's `breaks` option). */
  breaks?: boolean;
  /**
   * Enable checkbox task-lists (`- [ ]` / `- [x]`). Default true; Mattermost
   * renders the same task-list markdown, so it round-trips to a checklist there.
   */
  tasks?: boolean;
  /**
   * Enable the `:shortcode:` autocomplete dropdown and ASCII-smiley
   * (kaomoji) text-expansion. Default true. Set to false in tests or in
   * read-only contexts where the suggestion plugin would be inert anyway.
   */
  emoji?: boolean;
  /**
   * Enable the underline mark + `<u>` round-trip. Default false: Mattermost
   * markdown has no underline, so it's only useful in the notes editor.
   */
  underline?: boolean;
  /**
   * Enable the highlight mark (`<mark>`). Default false: MM has no highlight, so
   * notes-only.
   */
  highlight?: boolean;
}

export function buildExtensions({
  placeholder,
  breaks = true,
  tasks = true,
  emoji = true,
  underline = false,
  highlight = false,
}: BuildExtensionsOptions = {}) {
  return [
    StarterKit.configure({
      hardBreak: false,
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      link: false,
      // A dragged file is caught by the composer wrapper and always attached,
      // never inserted at a text position. The ProseMirror drop-cursor (a caret
      // line) would falsely promise placement, so it stays off.
      dropcursor: false,
      // StarterKit bundles Underline and enables it by default; keep it off
      // unless explicitly requested (notes), so `<u>` never reaches Mattermost.
      underline: underline ? {} : false,
    }),
    NonInclusiveLink.configure({ openOnClick: false, autolink: true, linkOnPaste: true }),
    CollapseEmptySelection,
    MmFriendlyHardBreak,
    MarkdownLink,
    ...(highlight ? [Highlight] : []),
    ...(tasks ? [TaskList, TaskItem.configure({ nested: true }), TaskListInputRule] : []),
    ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
    ...(emoji ? [KaomojiInputRules, EmojiSuggest] : []),
    Markdown.configure({
      html: true,
      transformCopiedText: true,
      transformPastedText: true,
      breaks,
    }),
  ];
}
