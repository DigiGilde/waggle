import { Editor } from '@tiptap/core';
import { describe, expect, it } from 'vitest';

import { renderSafeMarkdown } from '../../lib/markdown';
import { buildExtensions } from './tiptap-extensions';

// Underline + highlight are notes-only marks (Mattermost has neither). They
// serialise to HTML tags via tiptap-markdown (html: true) and must survive a
// reload and pass the renderSafeMarkdown sanitiser allowlist.
function makeNotesEditor(content = ''): Editor {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return new Editor({
    element: el,
    extensions: buildExtensions({ tasks: true, emoji: false, underline: true, highlight: true }),
    content,
  });
}

function getMarkdown(editor: Editor): string {
  return (editor.storage as unknown as { markdown: { getMarkdown: () => string } })
    .markdown.getMarkdown();
}

describe('notes underline/highlight marks', () => {
  it('underline serialises to <u>, reloads, and survives sanitisation', () => {
    const editor = makeNotesEditor('hallo');
    editor.commands.selectAll();
    editor.chain().focus().toggleUnderline().run();

    const md = getMarkdown(editor);
    expect(md).toBe('<u>hallo</u>');
    expect(makeNotesEditor(md).getHTML()).toContain('<u>');
    expect(renderSafeMarkdown(md)).toContain('<u>');
    editor.destroy();
  });

  it('highlight serialises to <mark> and survives sanitisation', () => {
    const editor = makeNotesEditor('let op');
    editor.commands.selectAll();
    editor.chain().focus().toggleHighlight().run();

    const md = getMarkdown(editor);
    expect(md).toContain('let op');
    expect(md).toContain('mark');
    expect(renderSafeMarkdown(md)).toContain('<mark>');
    editor.destroy();
  });

  it('the composer build has no underline mark (Mattermost-safe)', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const composer = new Editor({ element: el, extensions: buildExtensions({ tasks: false, emoji: false }) });
    expect(composer.schema.marks.underline).toBeUndefined();
    expect(composer.schema.marks.highlight).toBeUndefined();
    composer.destroy();
  });
});
