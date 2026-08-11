import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import MessageEditor from './MessageEditor.vue';

// EditorContent's own DOM append is a nextTick() nested inside a watchEffect
// (@tiptap/vue-3 EditorContent.ts) - the exact number of ticks between mount
// and the ProseMirror node landing in the document is an implementation
// detail. Poll instead of guessing a tick count, same approach as
// kaomoji.integration.test.ts's waitFor.
async function waitFor(fn: () => void, { timeout = 1000 } = {}): Promise<void> {
  const start = Date.now();
  let lastErr: unknown;
  while (Date.now() - start < timeout) {
    try {
      fn();
      return;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  throw lastErr;
}

/**
 * Integration test for the 'r' shortcut's focus path (CardDetailsModal ->
 * ReplyComposer -> MessageEditor.focus()): mount a real MessageEditor, with a
 * real MarkdownEditor and Tiptap underneath (nothing mocked), and prove
 * exposed `focus()` moves real DOM focus onto the actual editable element -
 * the ProseMirror contenteditable div - not onto MessageEditor's own wrapping
 * host (`.editor`/`field-box`). `attachTo: document.body` is required:
 * document.activeElement does not update for an element outside the document.
 */
describe('MessageEditor focus() integration', () => {
  it('moves real DOM focus onto the ProseMirror contenteditable, not the wrapper', async () => {
    const wrapper = mount(MessageEditor, {
      props: { value: '' },
      attachTo: document.body,
    });

    await waitFor(() => {
      expect(document.body.querySelector('.ProseMirror')).not.toBeNull();
    });

    (wrapper.vm as unknown as { focus: () => void }).focus();

    await waitFor(() => {
      expect(document.activeElement?.classList.contains('ProseMirror')).toBe(true);
    });

    const active = document.activeElement;
    expect(active?.getAttribute('contenteditable')).toBe('true');
    // Not the outer host: the wrapper carries 'field-box', ProseMirror never does.
    expect(active?.classList.contains('field-box')).toBe(false);

    wrapper.unmount();
  });
});
