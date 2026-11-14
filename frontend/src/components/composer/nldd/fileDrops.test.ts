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

function editor(doc: string): EditorView {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [markdown({ extensions: GFM }), fileDropGuard],
    }),
    parent,
  });
  return view;
}

/** A drop event carrying files, the way a browser delivers one. */
function transfer(files: File[]): DataTransfer {
  const dt = new DataTransfer();
  for (const file of files) dt.items.add(file);
  return dt;
}

function fire(v: EditorView, dt: DataTransfer): Event {
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: dt });
  v.contentDOM.dispatchEvent(event);
  return event;
}

describe('fileDropGuard', () => {
  it('keeps a dropped text file out of the document', async () => {
    const v = editor('hallo');
    const event = fire(
      v,
      transfer([
        new File(['GEHEIME INHOUD'], 'notes.txt', { type: 'text/plain' }),
      ]),
    );

    await new Promise((r) => setTimeout(r, 20));
    expect(v.state.doc.toString()).toBe('hallo');
    // Prevented, but still bubbling: the dropzone above does the uploading.
    expect(event.defaultPrevented).toBe(true);
  });
});
