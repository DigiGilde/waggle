/**
 * Keep files out of the document. Waggle attaches them; CodeMirror pastes them.
 *
 * `handlers.drop` reads a dropped file with a `FileReader` and inserts the text
 * (`@codemirror/view`), so dropping `notulen.md` on the composer both uploads it
 * and dumps its contents into the message. `handlers.paste` calls
 * `doPaste(view, '')` for a clipboard that holds only files, which replaces the
 * selection with the empty string - pasting a screenshot over a selected word
 * deletes the word.
 *
 * Returning true from here stops both: plugin handlers run before the built-in
 * one, which is appended last. It only calls `preventDefault`, never
 * `stopPropagation`, so the event still reaches `useFileDropzone` and the
 * composer's own paste handler, which are what do the uploading.
 */
import { EditorView } from '@codemirror/view';

function hasFiles(data: DataTransfer | null | undefined): boolean {
  return !!data && data.files.length > 0;
}

export const fileDropGuard = EditorView.domEventHandlers({
  drop: (event) => hasFiles(event.dataTransfer),
  // Text alongside the file wins: that is an ordinary paste that happens to
  // carry a file too.
  paste: (event) => hasFiles(event.clipboardData) && !event.clipboardData?.getData('text/plain'),
});
