import { markdown } from '@codemirror/lang-markdown';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { GFM } from '@lezer/markdown';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyLink, applyLinkChange, linkAt, removeLink, removeLinkChange } from './linkCommands';

// CodeMirror stops parsing when a Date.now() budget runs out; a frozen clock
// makes the tree depend on the document, not on how busy the machine is.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

/** Same language config as nldd-rich-text-editor uses, so the tree matches. */
function extensions(readOnly = false): Extension[] {
  return readOnly
    ? [markdown({ extensions: GFM }), EditorState.readOnly.of(true)]
    : [markdown({ extensions: GFM })];
}

/**
 * `|` marks the caret; two of them mark a selection. Both the input documents
 * and the assertions are written this way, so a test says where the caret ends
 * up instead of quoting an offset.
 */
function parse(marked: string): { doc: string; anchor: number; head: number } {
  const at: number[] = [];
  let doc = '';
  for (const ch of marked) {
    if (ch === '|') at.push(doc.length);
    else doc += ch;
  }
  return { doc, anchor: at[0] ?? doc.length, head: at[1] ?? at[0] ?? doc.length };
}

function stateFor(marked: string, readOnly = false): EditorState {
  const { doc, anchor, head } = parse(marked);
  return EditorState.create({ doc, selection: { anchor, head }, extensions: extensions(readOnly) });
}

/** The document after applying, with `|` back in at the caret. */
function applied(marked: string, url: string): string | null {
  const state = stateFor(marked);
  const spec = applyLinkChange(state, url);
  if (!spec) return null;
  const { state: next } = state.update(spec);
  const caret = next.selection.main.head;
  return next.doc.sliceString(0, caret) + '|' + next.doc.sliceString(caret);
}

function removed(marked: string): string | null {
  const state = stateFor(marked);
  const spec = removeLinkChange(state);
  if (!spec) return null;
  const { state: next } = state.update(spec);
  const caret = next.selection.main.head;
  return next.doc.sliceString(0, caret) + '|' + next.doc.sliceString(caret);
}

/** The href of the link in `doc`, read back with the caret inside it. */
function roundTrip(doc: string): string | undefined {
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.indexOf('](') },
    extensions: extensions(),
  });
  return linkAt(state)?.href;
}

describe('linkAt', () => {
  const doc = 'zie [de docs](https://example.org) hier';

  it('reads the link the caret sits in', () => {
    const link = linkAt(stateFor('zie [de do|cs](https://example.org) hier'));
    expect(link).not.toBeNull();
    expect(link?.text).toBe('de docs');
    expect(link?.href).toBe('https://example.org');
    expect(doc.slice(link!.from, link!.to)).toBe('[de docs](https://example.org)');
  });

  it('returns null when the caret is outside every link', () => {
    expect(linkAt(stateFor('zi|e [de docs](https://example.org) hier'))).toBeNull();
    expect(linkAt(stateFor('zie [de docs](https://example.org) hi|er'))).toBeNull();
  });

  it('counts a caret touching either edge', () => {
    // Same inclusive rule `syntax="hidden"` uses to reveal a construct's markers.
    expect(linkAt(stateFor('zie |[de docs](https://example.org) hier'))?.href).toBe('https://example.org');
    expect(linkAt(stateFor('zie [de docs](https://example.org)| hier'))?.href).toBe('https://example.org');
  });

  it('reads a link whose text contains an escaped bracket', () => {
    const link = linkAt(stateFor('zie [de \\] do|cs](https://example.org) hier'));
    expect(link?.text).toBe('de \\] docs');
    expect(link?.href).toBe('https://example.org');
  });

  it('unwraps an angle-bracketed destination', () => {
    expect(linkAt(stateFor('[do|cs](<https://example.org/a b>)'))?.href).toBe('https://example.org/a b');
  });

  it('ignores a reference link, which keeps its destination elsewhere', () => {
    expect(linkAt(stateFor('[re|f][1]\n\n[1]: https://example.org\n'))).toBeNull();
  });
});

describe('applyLinkChange', () => {
  it('wraps a non-empty selection and leaves the caret past the link', () => {
    expect(applied('zie |de docs| hier', 'https://example.org')).toBe(
      'zie [de docs](https://example.org)| hier',
    );
  });

  it('links the word the caret is in when nothing is selected', () => {
    expect(applied('zie do|cs hier', 'https://example.org')).toBe(
      'zie [docs](https://example.org)| hier',
    );
  });

  it('inserts empty brackets in whitespace, caret between them', () => {
    expect(applied('zie | hier', 'https://example.org')).toBe('zie [|](https://example.org) hier');
  });

  it('retargets the link at the caret and keeps text and caret', () => {
    expect(applied('zie [de |docs](https://example.org) hier', 'https://nieuw.example')).toBe(
      'zie [de |docs](https://nieuw.example) hier',
    );
  });

  it('retargets rather than nesting when the selection sits inside a link', () => {
    // Markdown has no nested links, so wrapping here would emit `[de [docs](..)](..)`.
    // The selection survives untouched; `|` renders its head.
    expect(applied('zie [de |docs|](https://example.org) hier', 'https://nieuw.example')).toBe(
      'zie [de docs|](https://nieuw.example) hier',
    );
  });

  it('fills in an empty destination', () => {
    // `[docs]()` has no URL node, so the range to write into is the parens.
    expect(applied('[do|cs]()', 'https://example.org')).toBe('[do|cs](https://example.org)');
  });

  it('wraps verbatim when the selection runs past the link', () => {
    // Not a retarget: the user selected more than the link, and a source editor
    // shows exactly the markdown that produces.
    expect(applied('zie [de |docs](https://example.org) hi|er', 'https://nieuw.example')).toBe(
      'zie [de [docs](https://example.org) hi](https://nieuw.example)|er',
    );
  });

  it('keeps a text with an escaped bracket while retargeting', () => {
    expect(applied('zie [de \\] do|cs](https://example.org) hier', 'https://nieuw.example')).toBe(
      'zie [de \\] do|cs](https://nieuw.example) hier',
    );
  });

  it('normalizes the typed value through normalizeLinkHref', () => {
    expect(applied('|docs|', 'example.org')).toBe('[docs](https://example.org)|');
    expect(applied('|docs|', 'sam@example.org')).toBe('[docs](mailto:sam@example.org)|');
  });

  it('wraps a multi-line selection as one link', () => {
    const out = applied('eerste |regel\ntweede| regel', 'https://example.org');
    expect(out).toBe('eerste [regel\ntweede](https://example.org)| regel');
    // And it is a single Link to the parser, not two broken halves.
    expect(roundTrip('eerste [regel\ntweede](https://example.org) regel')).toBe('https://example.org');
  });

  it('writes balanced parentheses bare, and reads them back', () => {
    const url = 'https://nl.wikipedia.org/wiki/Rust_(programmeertaal)';
    expect(applied('|docs|', url)).toBe(`[docs](${url})|`);
    expect(roundTrip(`[docs](${url})`)).toBe(url);
  });

  it('angle-wraps a destination that would otherwise end early', () => {
    // An unmatched ')' and a space both terminate a bare destination.
    expect(applied('|docs|', 'https://example.org/a(b')).toBe('[docs](<https://example.org/a(b>)|');
    expect(roundTrip('[docs](<https://example.org/a(b>)')).toBe('https://example.org/a(b');
    expect(applied('|docs|', 'https://example.org/a b')).toBe('[docs](<https://example.org/a b>)|');
    expect(roundTrip('[docs](<https://example.org/a b>)')).toBe('https://example.org/a b');
  });

  it('drops the link when the field is cleared', () => {
    expect(applied('zie [de |docs](https://example.org) hier', '   ')).toBe('zie de |docs hier');
    expect(applied('zie do|cs hier', '')).toBeNull();
  });

  it('changes nothing on a read-only document', () => {
    expect(applyLinkChange(stateFor('zie do|cs hier', true), 'https://example.org')).toBeNull();
  });
});

describe('removeLinkChange', () => {
  it('unwraps the link to its text, caret riding along', () => {
    expect(removed('zie [de |docs](https://example.org) hier')).toBe('zie de |docs hier');
  });

  it('returns null when there is no link at the caret', () => {
    expect(removed('zie de |docs hier')).toBeNull();
    expect(removed('zie [de docs](https://example.org) hi|er')).toBeNull();
  });

  it('returns null on a read-only document', () => {
    expect(removeLinkChange(stateFor('zie [de |docs](https://example.org) hier', true))).toBeNull();
  });
});

// A CodeMirror EditorView boots under happy-dom without shims; only the two
// dispatching wrappers need one, everything above runs on a bare EditorState.
function viewFor(marked: string, readOnly = false): EditorView {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  return new EditorView({ state: stateFor(marked, readOnly), parent });
}

describe('applyLink / removeLink', () => {
  // happy-dom fires selectionchange synchronously inside CodeMirror's own DOM
  // selection write, which re-enters EditorView.update; browsers queue it.
  const swallow = (event: Event) => event.stopImmediatePropagation();
  beforeEach(() => window.addEventListener('selectionchange', swallow, true));
  afterEach(() => window.removeEventListener('selectionchange', swallow, true));

  it('dispatches the edit and reports that it did', () => {
    const view = viewFor('zie do|cs hier');
    expect(applyLink(view, 'example.org')).toBe(true);
    expect(view.state.doc.toString()).toBe('zie [docs](https://example.org) hier');
    // The caret lands on the link's closing paren, which still counts as being
    // in it, so removing straight after apply is a clean round trip.
    expect(removeLink(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('zie docs hier');
    view.destroy();
  });

  it('unwraps through the view', () => {
    const view = viewFor('zie [de |docs](https://example.org) hier');
    expect(removeLink(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('zie de docs hier');
    view.destroy();
  });

  it('leaves a read-only editor alone', () => {
    const view = viewFor('zie [de |docs](https://example.org) hier', true);
    expect(applyLink(view, 'https://nieuw.example')).toBe(false);
    expect(removeLink(view)).toBe(false);
    expect(view.state.doc.toString()).toBe('zie [de docs](https://example.org) hier');
    view.destroy();
  });
});
