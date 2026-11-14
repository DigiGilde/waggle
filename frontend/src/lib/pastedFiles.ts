/**
 * Hand the files on a paste to `onFiles`. A paste without a file is left alone,
 * so the editor still pastes its text.
 *
 * A pasted screenshot arrives as `image.png` or with no real name; it is named
 * after the moment it was pasted, so two pastes do not read alike.
 */
export function takePastedFiles(e: ClipboardEvent, onFiles: (files: File[]) => void): void {
  const items = Array.from(e.clipboardData?.items ?? []);
  const pasted: File[] = [];
  for (const item of items) {
    if (item.kind === 'file') {
      const f = item.getAsFile();
      if (f) {
        if (!f.name || f.name === 'image.png' || f.name === 'unknown') {
          const ts = new Date()
            .toISOString()
            .slice(0, 19)
            .replace('T', ' ')
            .replace(/:/g, '-');
          pasted.push(new File([f], `Screenshot ${ts}.png`, { type: f.type || 'image/png' }));
        } else {
          pasted.push(f);
        }
      }
    }
  }
  if (pasted.length > 0) {
    e.preventDefault();
    onFiles(pasted);
  }
}
