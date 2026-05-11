/**
 * Regression: tiptap-markdown's default HardBreak serializer writes
 * backslash-newline (`\\\n`), which Mattermost's parser renders as a
 * literal backslash before the line break. Our override emits a plain
 * `\n` instead - Mattermost has `breaks: true` enabled and parses single
 * newlines as line breaks, so the visible result is identical without
 * the trailing backslash artefact.
 *
 * Tests the three user-observed entry-points: shift+enter, paste with
 * single newlines, and reload of a draft that contains single newlines.
 */
import { Editor } from '@tiptap/core';
import { describe, expect, it } from 'vitest';

import { buildExtensions } from './tiptap-extensions';

function makeEditor(initial = '') {
  return new Editor({
    extensions: buildExtensions({ breaks: true, tasks: true, emoji: false }),
    content: initial,
  });
}

function getMd(editor: Editor): string {
  return (editor.storage as unknown as { markdown: { getMarkdown: () => string } })
    .markdown.getMarkdown();
}

describe('multi-line markdown serialisation - no literal backslashes', () => {
  it('shift+enter -> hardBreak serialises as plain \\n', () => {
    const e = makeEditor('<p>Line 1Line 2</p>');
    e.commands.setTextSelection(7);
    e.commands.setHardBreak();
    expect(getMd(e)).toBe('Line 1\nLine 2');
    expect(getMd(e)).not.toContain('\\');
    e.destroy();
  });

  it('pasted multi-line plaintext serialises as plain \\n', () => {
    const e = makeEditor('<p></p>');
    e.commands.insertContent('Line 1\nLine 2');
    expect(getMd(e)).toBe('Line 1\nLine 2');
    expect(getMd(e)).not.toContain('\\');
    e.destroy();
  });

  it('draft reloaded from server with single \\n round-trips cleanly', () => {
    const e = makeEditor('Line 1\nLine 2');
    expect(getMd(e)).toBe('Line 1\nLine 2');
    expect(getMd(e)).not.toContain('\\');
    e.destroy();
  });

  it('still distinguishes paragraph break (\\n\\n) from hard break (\\n)', () => {
    const a = makeEditor('<p>A</p><p>B</p>');
    expect(getMd(a)).toBe('A\n\nB');
    a.destroy();

    const b = makeEditor('<p>A<br>B</p>');
    expect(getMd(b)).toBe('A\nB');
    b.destroy();
  });
});
