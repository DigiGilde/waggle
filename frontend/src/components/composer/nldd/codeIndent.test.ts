import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { GFM } from '@lezer/markdown';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  caretInCode,
  fenceContentLine,
  indentCodeChange,
  onFenceContentLine,
  outdentCodeChange,
} from './codeIndent';

// CodeMirror stops parsing when a Date.now() budget runs out; a frozen clock
// makes the tree depend on the document, not on how busy the machine is.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

// The element's own parser, which NLDD does not export (`text-editor.markdown.js`
// in `@nldd/design-system`): since 0.23 a four-space indent is text there.
const elementMarkdown = markdown({ extensions: [GFM, { remove: ['IndentedCode'] }] });

/** `|` marks the caret; two of them mark a selection. Same notation as linkCommands.test. */
function stateFor(marked: string): EditorState {
  const at: number[] = [];
  let doc = '';
  for (const ch of marked) {
    if (ch === '|') at.push(doc.length);
    else doc += ch;
  }
  return EditorState.create({
    doc,
    selection: { anchor: at[0] ?? doc.length, head: at[1] ?? at[0] ?? doc.length },
    extensions: [elementMarkdown],
  });
}

/** The document after applying, with `|` back in at the caret. */
function applied(state: EditorState, spec: ReturnType<typeof indentCodeChange>): string | null {
  if (!spec) return null;
  const tr = state.update(spec);
  const { from, to } = tr.state.selection.main;
  const doc = tr.state.doc.toString();
  return from === to
    ? doc.slice(0, from) + '|' + doc.slice(from)
    : doc.slice(0, from) + '|' + doc.slice(from, to) + '|' + doc.slice(to);
}

const FENCE = '```\nalpha\nbeta\n```';

describe('onFenceContentLine', () => {
  it('is true between the delimiters', () => {
    expect(onFenceContentLine(stateFor('```\nal|pha\nbeta\n```'))).toBe(true);
  });

  it('is false on the opening and closing delimiter lines', () => {
    expect(onFenceContentLine(stateFor('`|``\nalpha\n```'))).toBe(false);
    expect(onFenceContentLine(stateFor('```\nalpha\n`|``'))).toBe(false);
  });

  it('is false on an opening delimiter that carries a language', () => {
    expect(onFenceContentLine(stateFor('```py|thon\nalpha\n```'))).toBe(false);
  });

  it('is true on the last line of a fence the user has not closed yet', () => {
    expect(onFenceContentLine(stateFor('```\nalp|ha'))).toBe(true);
  });

  // Where the caret sits while typing: at the end of the document, with no node
  // to its right for `resolveInner(pos, 1)` to land in.
  it('is true at the very end of the document', () => {
    expect(onFenceContentLine(stateFor('```\nalpha|'))).toBe(true);
    expect(onFenceContentLine(stateFor('```\nalpha\n|'))).toBe(true);
  });

  // Looking left for the node is what makes the end-of-document case work, and
  // it is also what could make the line after the block look like code.
  it('is false just past the closing delimiter', () => {
    expect(onFenceContentLine(stateFor('```\nalpha\n```|'))).toBe(false);
    expect(onFenceContentLine(stateFor('```\nalpha\n```\n|erna'))).toBe(false);
  });

  it('is false outside any code block', () => {
    expect(onFenceContentLine(stateFor('gewoon een z|in'))).toBe(false);
    expect(onFenceContentLine(stateFor('een `co|de` span'))).toBe(false);
  });

  // An indented code block wears its indentation as the block marker, so Tab
  // leaves it alone; to the element's parser it is not even a node.
  it('is false in a four-space indented code block', () => {
    expect(onFenceContentLine(stateFor('tekst\n\n    al|pha'))).toBe(false);
  });
});

describe('caretInCode', () => {
  it('covers all three kinds of code', () => {
    expect(caretInCode(stateFor('```\nal|pha\n```'))).toBe(true);
    expect(caretInCode(stateFor('tekst\n\n    al|pha'))).toBe(true);
    expect(caretInCode(stateFor('een `co|de` span'))).toBe(true);
  });

  it('covers the caret where the user actually types', () => {
    expect(caretInCode(stateFor('```\nlet x = 1 :smi|'))).toBe(true);
  });

  it('is false in running text', () => {
    expect(caretInCode(stateFor('gewoon een :smi|'))).toBe(false);
  });

  // Where marked (and Mattermost) render an indented line as code.
  it('covers an indented code block the element reads as text', () => {
    expect(caretInCode(stateFor('    x = :)|'))).toBe(true);
    expect(caretInCode(stateFor('# Kop\n\n    x = :)|'))).toBe(true);
    expect(caretInCode(stateFor('tekst\n\n\tx = :)|'))).toBe(true);
    expect(caretInCode(stateFor('tekst\n\n    een\n    twee :)|'))).toBe(true);
    expect(caretInCode(stateFor('    een\n\n    twee :)|'))).toBe(true);
  });

  it('is false on an indented line that continues a paragraph', () => {
    expect(caretInCode(stateFor('tekst\n    vervolg :)|'))).toBe(false);
    expect(caretInCode(stateFor('    een\nplain\n    drie :)|'))).toBe(false);
  });

  it('is false below four columns of indent', () => {
    expect(caretInCode(stateFor('tekst\n\n   drie spaties :)|'))).toBe(false);
  });
});

describe('fenceContentLine', () => {
  // Where the caret belongs after the code-block button runs: NLDD leaves it on
  // the opening ```, so the first thing typed lands in the fence.
  it('is the code line below the opening delimiter', () => {
    expect(fenceContentLine(stateFor('`|``\nconst a = 1;\n```'))?.text).toBe('const a = 1;');
  });

  it('is the empty line of a block with no code yet', () => {
    expect(fenceContentLine(stateFor('`|``\n\n```'))?.text).toBe('');
  });

  it('is the code line above the closing delimiter', () => {
    expect(fenceContentLine(stateFor('```\nconst a = 1;\n`|``'))?.text).toBe('const a = 1;');
  });

  it('is null when the caret is not on a delimiter', () => {
    expect(fenceContentLine(stateFor('```\ncon|st a = 1;\n```'))).toBeNull();
    expect(fenceContentLine(stateFor('gewoon een z|in'))).toBeNull();
  });
});

describe('indentCodeChange', () => {
  it('inserts two spaces at the line start and takes the caret with it', () => {
    const s = stateFor('```\n|alpha\nbeta\n```');
    expect(applied(s, indentCodeChange(s))).toBe('```\n  |alpha\nbeta\n```');
  });

  it('shifts the whole line when the caret sits inside it', () => {
    const s = stateFor('```\nal|pha\nbeta\n```');
    expect(applied(s, indentCodeChange(s))).toBe('```\n  al|pha\nbeta\n```');
  });

  it('indents every line a selection touches', () => {
    const s = stateFor('```\nal|pha\nbe|ta\n```');
    expect(applied(s, indentCodeChange(s))).toBe('```\n  al|pha\n  be|ta\n```');
  });

  it('leaves a line the selection only reaches the start of', () => {
    const s = stateFor('```\n|alpha\n|beta\n```');
    expect(applied(s, indentCodeChange(s))).toBe('```\n  |alpha\n|beta\n```');
  });
});

describe('outdentCodeChange', () => {
  it('removes two leading spaces', () => {
    const s = stateFor('```\n  al|pha\n```');
    expect(applied(s, outdentCodeChange(s))).toBe('```\nal|pha\n```');
  });

  it('removes a single space when that is all there is', () => {
    const s = stateFor('```\n al|pha\n```');
    expect(applied(s, outdentCodeChange(s))).toBe('```\nal|pha\n```');
  });

  // indentLess rewrites the whole leading run through indentString, which turns
  // a pasted tab into spaces - inside the one region shipped verbatim.
  it('removes one tab and leaves the rest of the run alone', () => {
    const s = stateFor('```\n\t\tal|pha\n```');
    expect(applied(s, outdentCodeChange(s))).toBe('```\n\tal|pha\n```');
  });

  it('does nothing when no touched line is indented', () => {
    expect(outdentCodeChange(stateFor('```\nal|pha\n```'))).toBeNull();
  });

  it('outdents only the indented lines of a selection', () => {
    const s = stateFor('```\n  al|pha\nbe|ta\n```');
    expect(applied(s, outdentCodeChange(s))).toBe('```\nal|pha\nbe|ta\n```');
  });
});

describe('the fence itself is never indented', () => {
  it('has no indent change on a delimiter line', () => {
    // Four spaces in front of ``` stops it being a fence at all.
    expect(onFenceContentLine(stateFor('|' + FENCE))).toBe(false);
  });
});
