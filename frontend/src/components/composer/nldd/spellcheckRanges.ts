/**
 * Keep the browser's spell check off the Mattermost syntax NLDD does not know:
 * `@mentions`, `~channels` and `:shortcodes:`. NLDD itself leaves out code and
 * URLs. A `spellcheck="false"` span inside the contenteditable overrides the
 * `true` on the content itself.
 */
import type { EditorState } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';

import { SHORTCODE_RE } from '../../../lib/markdown';
import { MENTION_RE } from '../../../lib/mentions';

// Same lead set as MENTION_RE, so `a~b` and the `~~` of a strikethrough stay text.
const CHANNEL_RE = /(^|[\s([{<"'])~([a-z0-9_-]+)/gi;

const noSpellcheck = Decoration.mark({ attributes: { spellcheck: 'false' } });

export function notProseRanges(
  state: EditorState,
  ranges: readonly { from: number; to: number }[],
): [number, number][] {
  const out: [number, number][] = [];
  for (const { from, to } of ranges) {
    const text = state.sliceDoc(from, to);
    for (const re of [MENTION_RE, CHANNEL_RE]) {
      for (const m of text.matchAll(re)) {
        out.push([from + m.index + m[1].length, from + m.index + m[0].length]);
      }
    }
    for (const m of text.matchAll(SHORTCODE_RE)) {
      out.push([from + m.index, from + m.index + m[0].length]);
    }
  }
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

function build(view: EditorView): DecorationSet {
  return Decoration.set(
    notProseRanges(view.state, view.visibleRanges).map(([from, to]) =>
      noSpellcheck.range(from, to),
    ),
  );
}

export const spellcheckRanges = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged) {
        this.decorations = build(u.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);
