import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { GFM } from '@lezer/markdown';
import { afterEach, describe, expect, it } from 'vitest';

import { fileDropGuard } from './fileDrops';

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
});

function editor(
  doc: string,
  selection?: { anchor: number; head: number },
  guarded = true,
): EditorView {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  view = new EditorView({
    state: EditorState.create({
      doc,
      selection,
      extensions: guarded
        ? [markdown({ extensions: GFM }), fileDropGuard]
        : [markdown({ extensions: GFM })],
    }),
    parent,
  });
  return view;
}

/** A drop or paste event carrying files, the way a browser delivers one. */
function transfer(files: File[], text = ''): DataTransfer {
  const dt = new DataTransfer();
  for (const file of files) dt.items.add(file);
  if (text) dt.setData('text/plain', text);
  return dt;
}

function fire(v: EditorView, type: 'drop' | 'paste', dt: DataTransfer): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(
    event,
    type === 'drop' ? 'dataTransfer' : 'clipboardData',
    { value: dt },
  );
  v.contentDOM.dispatchEvent(event);
  return event;
}

describe('fileDropGuard', () => {
  it('keeps a dropped text file out of the document', async () => {
    const v = editor('hallo');
    const event = fire(
      v,
      'drop',
      transfer([
        new File(['GEHEIME INHOUD'], 'notes.txt', { type: 'text/plain' }),
      ]),
    );

    await new Promise((r) => setTimeout(r, 20));
    expect(v.state.doc.toString()).toBe('hallo');
    // Prevented, but still bubbling: the dropzone above does the uploading.
    expect(event.defaultPrevented).toBe(true);
  });

  it('keeps a pasted screenshot from eating the selection', async () => {
    // The built-in paste handler runs doPaste(view, ''), which replaces the
    // selection with nothing.
    const v = editor('hallo wereld', { anchor: 0, head: 5 });
    fire(
      v,
      'paste',
      transfer([
        new File([new Uint8Array([1, 2])], 'shot.png', { type: 'image/png' }),
      ]),
    );

    await new Promise((r) => setTimeout(r, 20));
    expect(v.state.doc.toString()).toBe('hallo wereld');
  });

  // For anything without a file the guard must be invisible, so these compare
  // against the same editor without it. `defaultPrevented` cannot tell them
  // apart: CodeMirror prevents an ordinary paste too, then inserts the text.
  // Only paste: a plain-text *drop* cannot be exercised here, because
  // CodeMirror's own handler dispatches from inside a measure and happy-dom
  // gives it no coordinates ('update in progress'). The guard asks the same
  // question of both events, so this covers the condition.
  it.each([['paste', 'hallo', { anchor: 5, head: 5 }, ' wereld']] as const)(
    'leaves a plain-text %s exactly as it was',
    async (type, doc, selection, text) => {
      // One view at a time: two live views in the same tick makes CodeMirror
      // throw 'update in progress'.
      const run = async (guard: boolean) => {
        const v = editor(doc, selection, guard);
        fire(v, type, transfer([], text));
        await new Promise((r) => setTimeout(r, 20));
        const out = v.state.doc.toString();
        v.destroy();
        view = null;
        await new Promise((r) => setTimeout(r, 0));
        return out;
      };
      expect(await run(true)).toBe(await run(false));
    },
  );
});
