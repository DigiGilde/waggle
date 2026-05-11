import type { Editor } from '@tiptap/core';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { defineComponent, ref } from 'vue';

import MarkdownEditor from './MarkdownEditor.vue';
import { KAOMOJI_MAP } from './extensions/kaomoji';

/**
 * Integration test: mount a real MarkdownEditor (Vue), type a kaomoji + space,
 * and verify the editor's plain-text content contains the unicode emoji. We do
 * this for one entry per (nose, no-nose, special) family - exhaustively
 * looping all 30 entries makes the test slow without much added confidence,
 * since they all share the same InputRule template.
 */
const SAMPLE_PATTERNS = [
  ':)',
  ':-)',
  ':(',
  ':-D',
  ':-P',
  ';)',
  ':-/',
  '<3',
  '</3',
  'xD',
];

function mountEditor(): Promise<Editor> {
  return new Promise((resolve) => {
    const Harness = defineComponent({
      setup() {
        const value = ref('');
        function handleChange(md: string) {
          value.value = md;
        }
        function handleReady(editor: Editor) {
          resolve(editor);
        }
        return { value, handleChange, handleReady };
      },
      template: `<MarkdownEditor :value="value" :onChange="handleChange" :onReady="handleReady" />`,
      components: { MarkdownEditor },
    });
    mount(Harness);
  });
}

function typeText(editor: Editor, text: string) {
  // Tiptap's input-rule plugin only fires on `handleTextInput` (real DOM
  // typed input) or on transactions tagged with the `applyInputRules` meta.
  // Programmatic insertContent does not fire them. Drive `handleTextInput`
  // directly so the test path matches the production code path.
  for (const ch of text) {
    const { from, to } = editor.state.selection;
    const view = editor.view;
    const deflt = () => view.state.tr.insertText(ch, from, to);
    const handled = view.someProp('handleTextInput', (fn) =>
      fn(view, from, to, ch, deflt),
    );
    if (!handled) {
      view.dispatch(deflt());
    }
  }
}

async function waitFor(fn: () => void, { timeout = 1000 } = {}): Promise<void> {
  const start = Date.now();
  let lastErr: unknown;
  while (Date.now() - start < timeout) {
    try {
      fn();
      return;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  throw lastErr;
}

describe('kaomoji integration', () => {
  for (const pattern of SAMPLE_PATTERNS) {
    it(`replaces "${pattern} " with the unicode emoji`, async () => {
      const expected = KAOMOJI_MAP.find((e) => e.pattern === pattern)!.emoji;
      const editor = await mountEditor();
      // Need a leading word-boundary; type a literal "x " first then the
      // pattern + trailing space (the InputRule trigger).
      typeText(editor, 'x ');
      typeText(editor, pattern);
      typeText(editor, ' ');
      await waitFor(() => {
        const text = editor.getText();
        expect(text).toContain(expected);
        expect(text).not.toContain(pattern);
      }, { timeout: 1000 });
    });
  }

  it('does NOT replace inside a word (no leading whitespace)', async () => {
    const editor = await mountEditor();
    // "asdf:D " - the leading "f" before ":D" disables the rule.
    typeText(editor, 'asdf:D ');
    await waitFor(() => {
      const text = editor.getText();
      // The literal pattern stays put.
      expect(text).toContain(':D');
    }, { timeout: 1000 });
  });
});
