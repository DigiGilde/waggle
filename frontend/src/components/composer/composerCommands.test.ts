import { Editor } from '@tiptap/core';
import { describe, expect, it } from 'vitest';

import { buildExtensions } from './tiptap-extensions';
import {
  FORMAT_ITEMS,
  activeFormatKeys,
  activeHeadingLevel,
  normalizeLinkHref,
  runFormat,
  setBlockLevel,
} from './composerCommands';

function makeEditor(content = 'hallo wereld'): Editor {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return new Editor({ element: el, extensions: buildExtensions({ tasks: false, emoji: false }), content });
}

function md(editor: Editor): string {
  return (editor.storage as unknown as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();
}

describe('composerCommands - format toggles', () => {
  it('runFormat("bold") wraps the selection in **', () => {
    const editor = makeEditor();
    editor.commands.selectAll();
    runFormat(editor, 'bold');
    expect(md(editor)).toContain('**hallo wereld**');
    editor.destroy();
  });

  it('activeFormatKeys reflects the bold mark under the selection', () => {
    const editor = makeEditor();
    editor.commands.selectAll();
    editor.commands.toggleBold();
    expect(activeFormatKeys(editor).has('bold')).toBe(true);
    expect(activeFormatKeys(editor).has('italic')).toBe(false);
    editor.destroy();
  });

  it('runFormat("strike") wraps the selection in ~~', () => {
    const editor = makeEditor();
    editor.commands.selectAll();
    runFormat(editor, 'strike');
    expect(md(editor)).toContain('~~hallo wereld~~');
    editor.destroy();
  });

  it('runFormat("codeBlock") produces a fenced code block', () => {
    const editor = makeEditor('print(1)');
    editor.commands.selectAll();
    runFormat(editor, 'codeBlock');
    expect(md(editor)).toContain('```');
    editor.destroy();
  });

  it('every FORMAT_ITEM has a Dutch label, an icon-or-customIcon and runs without throwing', () => {
    const editor = makeEditor();
    for (const item of FORMAT_ITEMS) {
      expect(item.label).toBeTruthy();
      expect(item.icon || item.customIcon).toBeTruthy();
      editor.commands.selectAll();
      expect(() => runFormat(editor, item.key)).not.toThrow();
    }
    editor.destroy();
  });
});

describe('composerCommands - normalizeLinkHref', () => {
  it('prepends https:// to a scheme-less host', () => {
    expect(normalizeLinkHref('google.com')).toBe('https://google.com');
    expect(normalizeLinkHref('www.example.com/pad')).toBe('https://www.example.com/pad');
  });

  it('leaves full URLs and mailto:/tel: untouched', () => {
    expect(normalizeLinkHref('https://x.io')).toBe('https://x.io');
    expect(normalizeLinkHref('http://x.io')).toBe('http://x.io');
    expect(normalizeLinkHref('mailto:a@b.com')).toBe('mailto:a@b.com');
    expect(normalizeLinkHref('tel:+3120')).toBe('tel:+3120');
  });

  it('turns a bare e-mail address into a mailto: link', () => {
    expect(normalizeLinkHref('sam@example.com')).toBe('mailto:sam@example.com');
  });

  it('trims and treats empty input as no href', () => {
    expect(normalizeLinkHref('  ')).toBe('');
    expect(normalizeLinkHref('  google.com  ')).toBe('https://google.com');
  });
});

describe('composerCommands - headings (Kop 1-6)', () => {
  it('setBlockLevel(2) turns the line into ## and reports level 2', () => {
    const editor = makeEditor('kopje');
    editor.commands.selectAll();
    setBlockLevel(editor, 2);
    expect(md(editor)).toContain('## kopje');
    expect(activeHeadingLevel(editor)).toBe(2);
    editor.destroy();
  });

  it('supports all six levels', () => {
    const editor = makeEditor('x');
    for (const level of [1, 2, 3, 4, 5, 6] as const) {
      editor.commands.selectAll();
      setBlockLevel(editor, level);
      expect(md(editor)).toContain('#'.repeat(level) + ' x');
      expect(activeHeadingLevel(editor)).toBe(level);
    }
    editor.destroy();
  });

  it('setBlockLevel(0) returns to a paragraph (level 0)', () => {
    const editor = makeEditor('terug');
    editor.commands.selectAll();
    setBlockLevel(editor, 3);
    setBlockLevel(editor, 0);
    expect(md(editor).trim()).toBe('terug');
    expect(activeHeadingLevel(editor)).toBe(0);
    editor.destroy();
  });
});
