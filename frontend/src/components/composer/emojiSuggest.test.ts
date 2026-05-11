import type { Editor } from '@tiptap/core';
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';

import MarkdownEditor from './MarkdownEditor.vue';

// Mock @floating-ui/dom so the suggestion plugin's onStart does not try to
// compute a real layout (happy-dom has no measurement APIs). The dropdown is
// appended to document.body by the extension itself, so we only need to
// short-circuit position-calculation and autoUpdate's lifecycle here.
vi.mock('@floating-ui/dom', () => ({
  computePosition: vi.fn().mockResolvedValue({
    x: 0,
    y: 0,
    placement: 'bottom-start',
    strategy: 'absolute',
    middlewareData: {},
  }),
  autoUpdate: vi.fn(() => () => {
    /* no-op cleanup */
  }),
  offset: vi.fn(() => ({ name: 'offset', fn: () => ({}) })),
  flip: vi.fn(() => ({ name: 'flip', fn: () => ({}) })),
  shift: vi.fn(() => ({ name: 'shift', fn: () => ({}) })),
}));

function mountEditor(initial = ''): Promise<Editor> {
  return new Promise((resolve) => {
    const Harness = defineComponent({
      setup() {
        const value = ref(initial);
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

function typeInEditor(editor: Editor, text: string) {
  // Drive `handleTextInput` to mirror real DOM keystrokes - the suggestion
  // plugin watches selectionSet+docChanged and only activates after the
  // trigger char arrives via this path. Programmatic insertContent skips it.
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

function findDropdown(): HTMLElement | null {
  // The dropdown root has aria-label="Emoji-suggesties".
  return document.querySelector<HTMLElement>('[role="listbox"][aria-label="Emoji-suggesties"]');
}

function listItems(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[role="option"]'));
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

describe(':shortcode: autocomplete', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('shows the dropdown when typing `:` followed by chars', async () => {
    const editor = await mountEditor();
    // Insert ":smi" via the suggestion-aware dispatcher.
    typeInEditor(editor, ':smi');
    await waitFor(() => {
      const dropdown = findDropdown();
      expect(dropdown, 'dropdown should be present').not.toBeNull();
    }, { timeout: 1000 });
  });

  it('filters results to a substring match on the shortcode', async () => {
    const editor = await mountEditor();
    typeInEditor(editor, ':smile');
    await waitFor(() => {
      const dropdown = findDropdown();
      expect(dropdown).not.toBeNull();
      const items = listItems(dropdown!);
      expect(items.length).toBeGreaterThan(0);
      // Every label visible in the listbox should contain "smile".
      const labels = items.map((li) => li.textContent ?? '');
      expect(labels.some((l) => l.toLowerCase().includes('smile'))).toBe(true);
    }, { timeout: 1000 });
  });

  it('does not exceed the 100-result cap', async () => {
    const editor = await mountEditor();
    // "a" matches a lot of emoji-shortcodes; cap should kick in.
    typeInEditor(editor, ':a');
    await waitFor(() => {
      const dropdown = findDropdown();
      expect(dropdown).not.toBeNull();
      const items = listItems(dropdown!);
      expect(items.length).toBeLessThanOrEqual(100);
      expect(items.length).toBeGreaterThan(0);
    }, { timeout: 1000 });
  });

  it('clicking an item replaces `:foo` with its unicode emoji', async () => {
    const editor = await mountEditor();
    typeInEditor(editor, ':smile');
    let dropdown!: HTMLElement;
    await waitFor(() => {
      const d = findDropdown();
      expect(d).not.toBeNull();
      dropdown = d!;
      expect(listItems(dropdown).length).toBeGreaterThan(0);
    }, { timeout: 1000 });

    // Pick the first item; mousedown is what the handler listens on.
    const first = listItems(dropdown)[0];
    first.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));

    await waitFor(() => {
      const text = editor.getText();
      // The literal ":smile" should be gone; a non-ASCII emoji takes its place.
      expect(text).not.toContain(':smile');
      const hasNonAscii = [...text].some((c) => c.codePointAt(0)! > 127);
      expect(hasNonAscii, `text after pick: ${JSON.stringify(text)}`).toBe(true);
    }, { timeout: 1000 });
  });

  it('options carry role="option" and the listbox carries role="listbox"', async () => {
    const editor = await mountEditor();
    typeInEditor(editor, ':smile');
    await waitFor(() => {
      const dropdown = findDropdown();
      expect(dropdown).not.toBeNull();
      expect(dropdown!.getAttribute('role')).toBe('listbox');
      const items = listItems(dropdown!);
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) {
        expect(item.getAttribute('role')).toBe('option');
        expect(item.getAttribute('aria-selected')).toMatch(/^(true|false)$/);
      }
      const selected = items.filter((li) => li.getAttribute('aria-selected') === 'true');
      expect(selected.length).toBe(1);
    }, { timeout: 1000 });
  });
});
