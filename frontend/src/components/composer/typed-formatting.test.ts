import type { Editor } from '@tiptap/core';
import { mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import { describe, expect, it } from 'vitest';

import MarkdownEditor from './MarkdownEditor.vue';

// Audit: formatting the user TYPES (vs. content loaded from a draft) must
// serialise to clean Mattermost markdown -- no stray backslash escapes. Loaded
// round-trips are covered by MarkdownEditor.test.ts; this covers the live path
// where StarterKit input rules fire as you type.

function mountEditor(): Promise<{ editor: Editor; latest: () => string }> {
  return new Promise((resolve) => {
    let latest = '';
    const Harness = defineComponent({
      setup() {
        const value = ref('');
        return {
          value,
          handleChange: (md: string) => { latest = md; },
          handleReady: (editor: Editor) => resolve({ editor, latest: () => latest }),
        };
      },
      template: `<MarkdownEditor :value="value" :onChange="handleChange" :onReady="handleReady" />`,
      components: { MarkdownEditor },
    });
    mount(Harness);
  });
}

function typeText(editor: Editor, text: string) {
  for (const ch of text) {
    const { from, to } = editor.state.selection;
    const view = editor.view;
    const deflt = () => view.state.tr.insertText(ch, from, to);
    const handled = view.someProp('handleTextInput', (fn) => fn(view, from, to, ch, deflt));
    if (!handled) view.dispatch(deflt());
  }
}

async function waitFor(fn: () => void, { timeout = 1000 } = {}): Promise<void> {
  const start = Date.now();
  let lastErr: unknown;
  while (Date.now() - start < timeout) {
    try { fn(); return; } catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 50)); }
  }
  throw lastErr;
}

const CASES: { name: string; type: string; expected: string }[] = [
  { name: 'bold', type: '**vet** klaar', expected: '**vet** klaar' },
  { name: 'italic', type: '*schuin* klaar', expected: '*schuin* klaar' },
  { name: 'inline code', type: '`code` klaar', expected: '`code` klaar' },
  { name: 'strikethrough', type: '~~weg~~ klaar', expected: '~~weg~~ klaar' },
  { name: 'bullet list', type: '- punt', expected: '- punt' },
  { name: 'ordered list', type: '1. een', expected: '1. een' },
  { name: 'blockquote', type: '> citaat', expected: '> citaat' },
  { name: 'heading', type: '## kop', expected: '## kop' },
];

describe('typed formatting round-trips', () => {
  for (const c of CASES) {
    it(`${c.name} serialises cleanly`, async () => {
      const { editor, latest } = await mountEditor();
      typeText(editor, c.type);
      await waitFor(() => expect(latest()).toBe(c.expected));
    });
  }
});
