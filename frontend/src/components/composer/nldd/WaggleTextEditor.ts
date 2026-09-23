/**
 * `<nldd-text-editor>` with the two things a Mattermost composer needs and
 * the element does not expose.
 *
 * NLDDCodeMirrorElement declares `view` and `buildExtensions()` as protected -
 * a documented seam for subclasses - and `connectedCallback` re-runs
 * `buildExtensions()` after a detach/reattach, so an override survives being
 * moved in the DOM. What the public API is missing:
 *
 * 1. Insert at the caret. `value =` replaces the whole document and drops the
 *    caret to 0, which the emoji picker and both typeaheads need.
 * 2. A caret anchor, so a consumer-owned typeahead can position itself. The
 *    element's own `@`-typeahead cannot be used: it inserts `[@Label](user:id)`
 *    where Mattermost needs `@username`, its trigger is `@`-only (so no
 *    `:shortcode`), and its rows are text-only (no avatars).
 */
import { EditorView, keymap } from '@codemirror/view';
import { Compartment, type EditorState, type Extension, Prec } from '@codemirror/state';
import { NLDDTextEditor } from '@nldd/design-system/text-editor';

import {
  caretInCode,
  fenceContentLine,
  indentCodeChange,
  onFenceContentLine,
  outdentCodeChange,
} from './codeIndent';
import { fileDropGuard } from './fileDrops';
import { hideMarkdownMarkers } from './hideMarkers';
import { linePrefixChange } from './linePrefix';
import { KAOMOJI_MAP } from './kaomoji';
import { applyLink, linkAt, removeLink, type LinkAtCaret } from './linkCommands';
import { isNotesMarkActive, notesMarks, toggleNotesMark } from './notesMarks';
import { quoteBar } from './quoteBar';
import { spellcheckRanges } from './spellcheckRanges';

/** Longest first, so a shorter pattern cannot win inside a longer one. */
const KAOMOJI = [...KAOMOJI_MAP].sort((a, b) => b.pattern.length - a.pattern.length);

/**
 * Kaomoji expansion. inputHandler is an accumulating facet, so adding one
 * alongside NLDD's own extensions cannot conflict (unlike `autocompletion`,
 * whose `override` field throws on a second contributor).
 */
const kaomojiInput = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== ' ' && text !== '\n') return false;
  const line = view.state.doc.lineAt(from);
  const before = view.state.sliceDoc(line.from, from);
  for (const { pattern, emoji } of KAOMOJI) {
    if (!before.endsWith(pattern)) continue;
    const start = from - pattern.length;
    const lead = start > line.from ? view.state.sliceDoc(start - 1, start) : '';
    if (lead && !/\s/.test(lead)) continue;
    view.dispatch({
      changes: { from: start, to, insert: emoji + text },
      selection: { anchor: start + emoji.length + text.length },
      userEvent: 'input.type',
    });
    return true;
  }
  return false;
});

/**
 * CodeMirror sets `spellcheck="false"` on its content, and NLDD does not
 * override it. Autocorrect and autocapitalize stay off.
 */
const spellcheck: Extension = [
  EditorView.contentAttributes.of({ spellcheck: 'true' }),
  spellcheckRanges,
];

/**
 * Whether the caret's line is a list item. Not `canIndent`: that is false on the
 * first item of a list, which would make Tab move focus on one bullet and
 * indent on the next - two identical-looking lines, two behaviours.
 */
function onListLine(state: EditorState): boolean {
  const line = state.doc.lineAt(state.selection.main.head);
  return /^\s*(?:[-*+]|\d+[.)])\s/.test(line.text);
}

export class WaggleTextEditor extends NLDDTextEditor {
  private _notes = new Compartment();
  private _notesMarks = false;
  private _spellcheck = new Compartment();
  private _spellcheckOn = false;

  /**
   * `<u>` and `<mark>`, for the notes editor only: Mattermost renders neither,
   * so a message would look different once sent.
   */
  get notesMarks(): boolean {
    return this._notesMarks;
  }
  set notesMarks(on: boolean) {
    this._notesMarks = on;
    this.reconfigure(this._notes, on ? notesMarks : []);
  }

  get checkSpelling(): boolean {
    return this._spellcheckOn;
  }
  set checkSpelling(on: boolean) {
    this._spellcheckOn = on;
    this.reconfigure(this._spellcheck, on ? spellcheck : []);
  }

  protected buildExtensions(): Extension[] {
    return [
      ...super.buildExtensions(),
      quoteBar,
      kaomojiInput,
      fileDropGuard,
      hideMarkdownMarkers,
      this._notes.of(this._notesMarks ? notesMarks : []),
      this._spellcheck.of(this._spellcheckOn ? spellcheck : []),
      this.indentKeymap(),
    ];
  }

  /**
   * Mod-] / Mod-[ never reach CodeMirror's generic `indentMore`/`indentLess`.
   *
   * NLDD spreads `defaultKeymap`, which puts two spaces on whatever line the
   * caret is on - including the ``` line itself, where four spaces stop it
   * being a fence. Measured through `renderSafeMarkdown`, two presses on an
   * ordinary sentence give `    zin`, which comes out as `<code>zin</code>`:
   * the message would arrive at Mattermost as code.
   *
   * They are not repurposed as the nesting shortcut either, because on macOS
   * the browser owns them for history navigation and takes them before the page
   * does (reported from a real browser; Playwright cannot show this, since it
   * injects keys past the browser's own shortcut handling). Nesting is on Tab
   * and on the toolbar.
   *
   * `Prec.highest` because NLDD's copy sits in a plain-precedence keymap and
   * this is appended after it, where equal precedence loses on source order.
   */
  private indentKeymap(): Extension {
    const fromShortcut = (nest: boolean) => (view: EditorView) => {
      if (onFenceContentLine(view.state)) this.applyCodeIndent(nest);
      return true;
    };
    return Prec.highest(
      keymap.of([
        { key: 'Mod-]', run: fromShortcut(true) },
        { key: 'Mod-[', run: fromShortcut(false) },
        { key: 'Tab', run: (v) => this.indentFromTab(v, true) },
        { key: 'Shift-Tab', run: (v) => this.indentFromTab(v, false) },
      ]),
    );
  }

  /**
   * Tab nests a list item and indents a line of code. Everywhere else it falls
   * through and moves focus, which is what markdown leaves it (see codeIndent).
   *
   * Shift-Tab falls through too when there is nothing left to remove. At column
   * zero it is the user reaching for the way back out, and swallowing the key
   * on an empty change would leave them stuck.
   *
   * Escape is the way out of the field; see NlddMarkdownEditor's onEscape.
   */
  private indentFromTab(view: EditorView, nest: boolean): boolean {
    if (onFenceContentLine(view.state)) return this.applyCodeIndent(nest);
    if (!onListLine(view.state)) return false;
    if (nest) this.indent();
    else this.outdent();
    return true;
  }

  /** False when there was nothing to change, so the key stays unconsumed. */
  private applyCodeIndent(nest: boolean): boolean {
    const view = this.writableView;
    const spec = view && (nest ? indentCodeChange(view.state) : outdentCodeChange(view.state));
    if (!view || !spec) return false;
    view.dispatch(spec);
    return true;
  }

  /**
   * The view, but only when it may be written to: a raw dispatch bypasses the
   * readOnly facet, so a disabled composer (mid-send) would still accept the
   * toolbar, the emoji picker and both typeaheads.
   */
  private get writableView(): EditorView | undefined {
    return this.view && !this.view.state.readOnly ? this.view : undefined;
  }

  /** Insert at the caret, replacing any selection. */
  insertAtCursor(text: string): void {
    const view = this.writableView;
    if (!view) return;
    const { from, to } = view.state.selection.main;
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + text.length },
      userEvent: 'input.type',
    });
    view.focus();
  }

  /** Replace an explicit range - how a typeahead commits its pick. */
  replaceRange(from: number, to: number, text: string): void {
    const view = this.writableView;
    if (!view) return;
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + text.length },
      userEvent: 'input.type',
    });
    view.focus();
  }

  /** Caret offset plus the line text before it, to drive a typeahead. */
  caretContext(): { pos: number; textBefore: string; inCode: boolean } | null {
    const view = this.view;
    if (!view) return null;
    const pos = view.state.selection.main.head;
    const line = view.state.doc.lineAt(pos);
    return { pos, textBefore: view.state.sliceDoc(line.from, pos), inCode: caretInCode(view.state) };
  }

  /** Viewport rect of the caret, to anchor a consumer popover. */
  caretRect(): DOMRect | null {
    const view = this.view;
    if (!view) return null;
    const c = view.coordsAtPos(view.state.selection.main.head);
    return c ? new DOMRect(c.left, c.top, c.right - c.left, c.bottom - c.top) : null;
  }

  /** NLDD has no task-list command, so this one is ours end to end. */
  toggleTaskLine(): void {
    this.applyLinePrefix('todo');
  }

  /**
   * Wrap the line in a fenced block, and leave the caret in the code.
   *
   * NLDD's own command puts the fences around the line and leaves the caret on
   * the opening ```, so the first thing typed lands in the delimiter and stops
   * it being one.
   */
  toggleCodeBlock(): void {
    const view = this.writableView;
    if (!view) return;
    const head = view.state.selection.main.head;
    const column = head - view.state.doc.lineAt(head).from;
    super.toggleCodeBlock();

    const after = this.view;
    const line = after && fenceContentLine(after.state);
    if (!after || !line) return;
    after.dispatch({ selection: { anchor: line.from + Math.min(column, line.length) } });
  }

  /** Level `0` is "paragraph", which only NLDD knows how to undo. */
  setHeading(level: number): void {
    if (this.applyLinePrefix(`heading${level}`)) return;
    super.setHeading(level as Parameters<NLDDTextEditor['setHeading']>[0]);
  }

  /**
   * Whether the caret sits just past a list marker (`- `, `1. `), where NLDD
   * deletes the marker and its space in one Backspace.
   *
   * That shortcut fights the rest of the editor: on the caret's line you are
   * looking at the source, and `## ` right next to it deletes a character at a
   * time. NLDD binds it at Prec.highest, so an appended extension cannot
   * outrank it - the consumer has to intercept the key before CodeMirror sees
   * it, which is what this predicate is for.
   */
  atListMarkerEnd(): boolean {
    const view = this.view;
    if (!view) return false;
    const sel = view.state.selection.main;
    if (!sel.empty) return false;
    const line = view.state.doc.lineAt(sel.head);
    return /^\s*(?:[-*+]|\d+[.)])\s+$/.test(view.state.sliceDoc(line.from, sel.head));
  }

  /** Delete exactly one character before the caret. */
  deleteCharBackward(): void {
    const view = this.writableView;
    if (!view) return;
    const { head } = view.state.selection.main;
    if (head === 0) return;
    view.dispatch({
      changes: { from: head - 1, to: head },
      selection: { anchor: head - 1 },
      userEvent: 'delete.backward',
    });
  }

  /** Run a toolbar button's command by its FORMAT_ITEMS key. */
  runFormat(key: string): void {
    if (this.applyLinePrefix(key)) return;
    const active = this.getState().active;
    switch (key) {
      case 'bold': this.toggleBold(); break;
      case 'italic': this.toggleItalic(); break;
      case 'strike': this.toggleStrikethrough(); break;
      case 'code': this.toggleInlineCode(); break;
      // setList is an exclusive picker: toggling the active type strips it and
      // bullet <-> ordered converts in one step. toggleBulletList would nest.
      case 'bulletList': this.setList(active.bulletList ? 'none' : 'bullet'); break;
      case 'orderedList': this.setList(active.orderedList ? 'none' : 'ordered'); break;
      case 'blockquote': this.toggleQuote(); break;
      case 'codeBlock': this.toggleCodeBlock(); break;
    }
  }

  /**
   * Line markers where the design system's own command does not fit a single
   * caret; see `linePrefix`. False when it does, so the caller falls through.
   */
  private applyLinePrefix(key: string): boolean {
    const view = this.writableView;
    const spec = view && linePrefixChange(view.state, key);
    if (!view || !spec) return false;
    view.dispatch(spec);
    view.focus();
    return true;
  }

  isTaskLine(): boolean {
    const view = this.view;
    if (!view) return false;
    return /^\s*[-*+] \[[ xX]\] /.test(
      view.state.doc.lineAt(view.state.selection.main.head).text,
    );
  }

  /* --- notes-only marks (see the `notesMarks` property above) --- */

  // Gated on the compartment, not only on the calling button: a keymap or a
  // stray menu value must not be able to put a literal `<u>` in a message.
  toggleUnderline(): void {
    if (this._notesMarks && this.view) toggleNotesMark(this.view, 'u');
  }
  toggleHighlight(): void {
    if (this._notesMarks && this.view) toggleNotesMark(this.view, 'mark');
  }
  isUnderlineActive(): boolean {
    return this.view ? isNotesMarkActive(this.view.state, 'u') : false;
  }
  isHighlightActive(): boolean {
    return this.view ? isNotesMarkActive(this.view.state, 'mark') : false;
  }

  /* --- links. The view is protected, so LinkBar goes through these. --- */

  /** The link the caret sits in, for prefilling the link bar. */
  linkAtCaret(): LinkAtCaret | null {
    return this.view ? linkAt(this.view.state) : null;
  }

  /** Apply `input` as a link; an empty value removes an existing one. */
  applyLink(input: string): void {
    if (this.view) applyLink(this.view, input);
  }

  removeLink(): void {
    if (this.view) removeLink(this.view);
  }
}

if (!customElements.get('waggle-text-editor')) {
  customElements.define('waggle-text-editor', WaggleTextEditor);
}

declare global {
  interface HTMLElementTagNameMap {
    'waggle-text-editor': WaggleTextEditor;
  }
}
