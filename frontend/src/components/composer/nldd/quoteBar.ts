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

const quoteLine = Decoration.line({ class: 'cm-wg-quote' });

/** Line starts inside a blockquote, ascending and deduped. */
export function quoteLineStarts(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
): number[] {
  const starts = new Set<number>();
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
          starts.add(line.from);
          if (line.to >= node.to) break;
          pos = line.to + 1;
        }
      },
    });
  }
  return [...starts].sort((a, b) => a - b);
}

function build(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const at of quoteLineStarts(view.state, view.visibleRanges)) {
    builder.add(at, at, quoteLine);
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
  '.cm-wg-quote': {
    position: 'relative',
    marginLeft: BAR_OFFSET,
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
});

export const quoteBar: Extension = [
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) this.decorations = build(update.view);
      }
    },
    { decorations: (v) => v.decorations },
  ),
  quoteBarTheme,
];
