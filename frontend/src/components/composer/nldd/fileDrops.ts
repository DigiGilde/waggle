/**
 * Keep a dropped file out of the document. Waggle attaches it; CodeMirror
 * pastes it.
 *
 * `handlers.drop` reads a dropped file with a `FileReader` and inserts the text
 * (`@codemirror/view`), so dropping `notulen.md` on the composer both uploads it
 * and dumps its contents into the message.
 *
 * Returning true from here stops that: plugin handlers run before the built-in
 * one, which is appended last. It only calls `preventDefault`, never
 * `stopPropagation`, so the event still reaches `useFileDropzone`, which does
 * the uploading.
 *
 * A paste needs no guard: the element's own handler takes every paste and
 * inserts only its text, so a clipboard of files inserts nothing.
 */
import { EditorView } from '@codemirror/view';

function hasFiles(data: DataTransfer | null | undefined): boolean {
  return !!data && data.files.length > 0;
}

export const fileDropGuard = EditorView.domEventHandlers({
  drop: (event) => hasFiles(event.dataTransfer),
});
