import type { Editor } from '@tiptap/core';
import { mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import { describe, expect, it } from 'vitest';

import MarkdownEditor from '../MarkdownEditor.vue';
import { openLinkOnClick } from './markdownLink';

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

// Drive `handleTextInput` char-by-char so input rules fire exactly as they do
// for real typed input (programmatic insertContent does not trigger them).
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

describe('markdownLink input rule', () => {
  it('serialises typed [text](url) as a clean markdown link', async () => {
    const { editor, latest } = await mountEditor();
    typeText(editor, '[Klik hier](https://example.com)');
    await waitFor(() => expect(latest()).toBe('[Klik hier](https://example.com)'));
  });

  it('keeps surrounding text around a typed link', async () => {
    const { editor, latest } = await mountEditor();
    typeText(editor, 'lees [de docs](https://example.com/docs) goed');
    await waitFor(() => expect(latest()).toBe('lees [de docs](https://example.com/docs) goed'));
  });

  it('leaves a bare URL untouched (autolink already covers it)', async () => {
    const { editor, latest } = await mountEditor();
    typeText(editor, 'zie https://example.com/pad ');
    await waitFor(() => expect(latest()).toContain('https://example.com/pad'));
    expect(latest()).not.toContain('\\[');
  });
});

describe('openLinkOnClick', () => {
  function clickOn(el: HTMLElement | null): { handled: boolean; defaulted: boolean } {
    let defaulted = false;
    const event = {
      target: el,
      preventDefault: () => { defaulted = true; },
    } as unknown as MouseEvent;
    return { handled: openLinkOnClick(event), defaulted };
  }

  it('handles a click on an http(s) link (prevents cursor placement)', () => {
    const a = document.createElement('a');
    a.href = 'https://example.com';
    const { handled, defaulted } = clickOn(a);
    expect(handled).toBe(true);
    expect(defaulted).toBe(true);
  });

  it('ignores a click that is not on a link', () => {
    const span = document.createElement('span');
    const { handled, defaulted } = clickOn(span);
    expect(handled).toBe(false);
    expect(defaulted).toBe(false);
  });

  it('ignores a non-http link (blocks javascript:/data:)', () => {
    const a = document.createElement('a');
    a.href = 'javascript:alert(1)';
    expect(clickOn(a).handled).toBe(false);
  });
});
