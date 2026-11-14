import { afterEach, describe, expect, it, vi } from 'vitest';

import { takePastedFiles } from './pastedFiles';

type Item = { kind: string; getAsFile: () => File | null };

const fileItem = (file: File | null): Item => ({ kind: 'file', getAsFile: () => file });
const textItem: Item = { kind: 'string', getAsFile: () => null };

/** A paste event the way a browser delivers one: the clipboard is only reachable
 *  through `clipboardData`. */
function pasteOf(items?: Item[]): ClipboardEvent {
  const event = new Event('paste', { cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: items && { items } });
  return event as ClipboardEvent;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('takePastedFiles', () => {
  it('names a bare image.png after the moment it was pasted', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-14T18:42:10Z'));
    const onFiles = vi.fn();

    takePastedFiles(pasteOf([fileItem(new File(['png'], 'image.png', { type: 'image/png' }))]), onFiles);

    const [files] = onFiles.mock.calls[0] as [File[]];
    expect(files.map((f) => f.name)).toEqual(['Screenshot 2026-11-14 18-42-10.png']);
    expect(files[0].type).toBe('image/png');
  });

  it.each([['an empty name', ''], ['the name "unknown"', 'unknown']])(
    'names a file with %s the same way, and types it image/png',
    (_label, name) => {
      const onFiles = vi.fn();

      takePastedFiles(pasteOf([fileItem(new File(['x'], name))]), onFiles);

      const [files] = onFiles.mock.calls[0] as [File[]];
      expect(files[0].name).toMatch(/^Screenshot \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}\.png$/);
      expect(files[0].type).toBe('image/png');
    },
  );

  it('keeps the name, and the file itself, of a file that has one', () => {
    const notulen = new File(['pdf'], 'notulen.pdf', { type: 'application/pdf' });
    const onFiles = vi.fn();

    takePastedFiles(pasteOf([fileItem(notulen)]), onFiles);

    expect(onFiles).toHaveBeenCalledWith([notulen]);
  });

  it('hands every file over in one call, in clipboard order, and takes the paste', () => {
    const a = new File(['a'], 'a.txt');
    const b = new File(['b'], 'b.txt');
    const event = pasteOf([fileItem(a), textItem, fileItem(null), fileItem(b)]);
    const onFiles = vi.fn();

    takePastedFiles(event, onFiles);

    expect(onFiles).toHaveBeenCalledOnce();
    expect(onFiles).toHaveBeenCalledWith([a, b]);
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    ['text only', [textItem]],
    ['a file the browser cannot read', [fileItem(null)]],
    ['an empty clipboard', []],
    ['no clipboard data at all', undefined],
  ])('leaves a paste with %s to the editor', (_label, items) => {
    const event = pasteOf(items);
    const onFiles = vi.fn();

    takePastedFiles(event, onFiles);

    expect(onFiles).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});
