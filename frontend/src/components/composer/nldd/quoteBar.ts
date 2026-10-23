/**
 * A left bar on blockquote lines.
 *
 * NLDD styles a quote italic and one step larger but gives it no bar
 * (`text-editor.styles.js:351-355`), which makes a short quote hard to pick out
 * from the line above it.
 *
 * A line decoration, not a marker: it has to survive whether or not the `> `
 * itself is hidden.
 */
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { type EditorState, type Extension, RangeSetBuilder } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';

import { isEditing } from './caretReveal';

const lineDecos = new Map<string, Decoration>();
function quoteLineDeco(depth: number, flush: boolean): Decoration {
  const key = `${depth}:${flush}`;
  let deco = lineDecos.get(key);
  if (!deco) {
    deco = Decoration.line({
      class: flush ? 'cm-wg-quote cm-wg-quote-flush' : 'cm-wg-quote',
      attributes: { style: `--wg-quote-depth: ${depth}` },
    });
    lineDecos.set(key, deco);
  }
  return deco;
}

/** A blockquote line, its nesting depth, and whether its `> ` is hidden right now. */
export type QuoteLine = { at: number; depth: number; flush: boolean };

const QUOTE_PREFIX = /^\s*(>+)/;

/** Blockquote line starts, ascending and deduped. */
export function quoteLines(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
): QuoteLine[] {
  const sel = state.selection.main;
  const lines = new Map<number, QuoteLine>();
  // A state parses itself under a 20ms budget capped at 3000 characters, so
  // `syntaxTree` alone can stop short of the range asked about.
  const upto = visibleRanges.reduce((max, r) => Math.max(max, r.to), 0);
  const tree = ensureSyntaxTree(state, upto) ?? syntaxTree(state);
  for (const { from, to } of visibleRanges) {
    tree.iterate({
      from,
      to,
      enter: (node) => {
        if (node.name !== 'Blockquote') return;
        let pos = node.from;
        while (pos <= node.to) {
          const line = state.doc.lineAt(pos);
          lines.set(line.from, {
            at: line.from,
            // A lazy continuation line has no `>` of its own.
            depth: QUOTE_PREFIX.exec(line.text)?.[1].length ?? 1,
            // Same rule as `hideMarkers`, so both agree on whether `> ` is shown.
            flush: !isEditing(sel, line.from, line.to),
          });
          if (line.to >= node.to) break;
          pos = line.to + 1;
        }
      },
    });
  }
  return [...lines.values()].sort((a, b) => a.at - b.at);
}

function build(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const { at, depth, flush } of quoteLines(view.state, view.visibleRanges)) {
    builder.add(at, at, quoteLineDeco(depth, flush));
  }
  return builder.finish();
}

/**
 * NLDD hangs the `> ` in a gutter (`text-indent: -x` against an equal
 * `padding-left`) and writes both as an *inline* style on its own line
 * decoration, which no class-based rule can override. A border on the line
 * would land exactly where that gutter puts the text, so the line shifts right
 * and the bar goes in the reclaimed margin.
 */
const BAR_OFFSET = 'calc(var(--primitives-space-12) + var(--primitives-space-2))';

const quoteBarTheme = EditorView.theme({
  // NLDD indents by the prefix's character count, so `>x` and `> x` differ once
  // the marker is hidden. Indent by depth instead; `!important` because NLDD
  // sets padding and text-indent as an inline style.
  '.cm-wg-quote': {
    position: 'relative',
    marginLeft: BAR_OFFSET,
    paddingLeft: 'calc(var(--wg-quote-depth) * var(--_text-editor-marker-advance)) !important',
  },
  '.cm-wg-quote::before': {
    content: '""',
    position: 'absolute',
    insetBlock: '0',
    left: `calc(-1 * ${BAR_OFFSET})`,
    // NLDD's own --semantics-blockquotes-border paints the bar in the *content*
    // colour, as loud as the text it marks.
    borderLeft: '3px solid var(--semantics-dividers-color)',
  },
  // With the `> ` hidden, NLDD's negative text-indent only shifts the first row.
  '.cm-wg-quote-flush': {
    textIndent: '0 !important',
  },
});

export const quoteBar: Extension = [
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(update: ViewUpdate) {
        // The caret decides whether `> ` is shown.
        if (update.docChanged || update.viewportChanged || update.selectionSet) {
          this.decorations = build(update.view);
        }
      }
    },
    { decorations: (v) => v.decorations },
  ),
  quoteBarTheme,
];
