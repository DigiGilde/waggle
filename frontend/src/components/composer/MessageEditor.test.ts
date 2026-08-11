import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

const fakeChain = { focus: () => fakeChain, insertContent: () => fakeChain, run: () => {} };
const fakeEditor = { chain: () => fakeChain };

// MarkdownEditor -> a textarea that fires onReady/onChange/onKeyDown so we can
// drive the editor contract without booting Tiptap.
vi.mock('./MarkdownEditor.vue', () => ({
  default: defineComponent({
    name: 'MarkdownEditor',
    props: ['value', 'onChange', 'onReady', 'onKeyDown', 'placeholder', 'tasks', 'readOnly', 'ariaLabel', 'extraExtensions'],
    mounted() {
      (this.$props as { onReady?: (e: unknown) => void }).onReady?.(fakeEditor);
    },
    setup(props) {
      return () =>
        h('textarea', {
          'data-testid': 'editor',
          value: props.value,
          'data-extensions': String((props.extraExtensions as unknown[])?.length ?? 0),
          onInput: (e: Event) => props.onChange?.((e.target as HTMLTextAreaElement).value),
          onKeydown: (e: KeyboardEvent) => props.onKeyDown?.(e),
        });
    },
  }),
}));

// FormatToolbar -> buttons that emit the three toolbar events.
vi.mock('./FormatToolbar.vue', () => ({
  default: defineComponent({
    name: 'FormatToolbar',
    props: ['editor', 'showTodo'],
    emits: ['open-link', 'attach', 'open-emoji'],
    setup(_props, { emit }) {
      return () =>
        h('div', [
          h('button', { 'data-testid': 'tb-attach', onClick: () => emit('attach') }, 'attach'),
          h('button', { 'data-testid': 'tb-emoji', onClick: () => emit('open-emoji') }, 'emoji'),
        ]);
    },
  }),
}));

vi.mock('./LinkBar.vue', () => ({
  default: defineComponent({ name: 'LinkBar', props: ['editor'], setup: () => () => h('div', { 'data-testid': 'linkbar' }) }),
}));
vi.mock('./EmojiPicker.vue', () => ({
  default: defineComponent({ name: 'EmojiPicker', setup: () => () => h('div', { 'data-testid': 'emoji' }) }),
}));

import MessageEditor from './MessageEditor.vue';

describe('MessageEditor', () => {
  it('emits change when the editor content changes', async () => {
    const w = mount(MessageEditor, { props: { value: '' } });
    await w.get('[data-testid="editor"]').setValue('hallo');
    expect(w.emitted('change')?.at(-1)).toEqual(['hallo']);
  });

  it('emits submit on Ctrl/Cmd+Enter', async () => {
    const w = mount(MessageEditor, { props: { value: 'x' } });
    await w.get('[data-testid="editor"]').trigger('keydown', { key: 'Enter', ctrlKey: true });
    expect(w.emitted('submit')).toHaveLength(1);
  });

  it('emits schedule on Ctrl/Cmd+Shift+Enter, not submit', async () => {
    const w = mount(MessageEditor, { props: { value: 'x' } });
    await w.get('[data-testid="editor"]').trigger('keydown', {
      key: 'Enter',
      ctrlKey: true,
      shiftKey: true,
    });
    expect(w.emitted('schedule')).toHaveLength(1);
    expect(w.emitted('submit')).toBeUndefined();
  });

  it('opens the link bar on Ctrl/Cmd+K', async () => {
    const w = mount(MessageEditor, { props: { value: '' } });
    expect(w.find('[data-testid="linkbar"]').exists()).toBe(false);
    await w.get('[data-testid="editor"]').trigger('keydown', { key: 'k', ctrlKey: true });
    expect(w.find('[data-testid="linkbar"]').exists()).toBe(true);
  });

  it('emits attach when the toolbar paperclip fires', async () => {
    const w = mount(MessageEditor, { props: { value: '' } });
    await w.get('[data-testid="tb-attach"]').trigger('click');
    expect(w.emitted('attach')).toHaveLength(1);
  });

  it('does not open popups while disabled', async () => {
    const w = mount(MessageEditor, { props: { value: '', disabled: true } });
    await w.get('[data-testid="editor"]').trigger('keydown', { key: 'k', ctrlKey: true });
    expect(w.find('[data-testid="linkbar"]').exists()).toBe(false);
  });

  it('wires a mention extension only when a fetcher is given', () => {
    const without = mount(MessageEditor, { props: { value: '' } });
    expect(without.get('[data-testid="editor"]').attributes('data-extensions')).toBe('0');
    const withFetch = mount(MessageEditor, {
      props: { value: '', mentionFetch: () => Promise.resolve([]) },
    });
    expect(withFetch.get('[data-testid="editor"]').attributes('data-extensions')).toBe('1');
  });

  // The height is a CSS contract: the prop lands on the box as a custom
  // property that only the .ProseMirror rule reads. No layout in happy-dom, so
  // this guards the wiring, not the rendered height.
  it('passes minHeight to the typing surface as a custom property', () => {
    const dflt = mount(MessageEditor, { props: { value: '' } });
    expect(dflt.element.getAttribute('style')).toContain('--editor-min-height: 3rem');
    const roomy = mount(MessageEditor, { props: { value: '', minHeight: '120px' } });
    expect(roomy.element.getAttribute('style')).toContain('--editor-min-height: 120px');
  });

  it('exposes focus()', () => {
    const w = mount(MessageEditor, { props: { value: '' } });
    expect(typeof (w.vm as unknown as { focus: () => void }).focus).toBe('function');
    (w.vm as unknown as { focus: () => void }).focus();
  });
});
