import { Extension, InputRule } from '@tiptap/core';
import HardBreak from '@tiptap/extension-hard-break';
import Placeholder from '@tiptap/extension-placeholder';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from 'tiptap-markdown';

import { EmojiSuggest } from './extensions/emojiSuggest';
import { KaomojiInputRules } from './extensions/kaomoji';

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
   * Enable checkbox task-lists (`- [ ]` / `- [x]`). Default true for notes.
   * Set false for Mattermost-bound composers - MM doesn't support interactive
   * task-items in posts, so they should just be a plain bullet-list there.
   */
  tasks?: boolean;
  /**
   * Enable the `:shortcode:` autocomplete dropdown and ASCII-smiley
   * (kaomoji) text-expansion. Default true. Set to false in tests or in
   * read-only contexts where the suggestion plugin would be inert anyway.
   */
  emoji?: boolean;
}

export function buildExtensions({
  placeholder,
  breaks = true,
  tasks = true,
  emoji = true,
}: BuildExtensionsOptions = {}) {
  return [
    StarterKit.configure({
      hardBreak: false,
      heading: { levels: [1, 2, 3] },
      link: { openOnClick: false, autolink: true, linkOnPaste: true },
    }),
    MmFriendlyHardBreak,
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
