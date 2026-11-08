import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

const fakeEditor = { insertAtCursor: vi.fn(), focus: vi.fn() };

// NlddMarkdownEditor -> a textarea that fires onReady/onChange/onKeyDown, so the
// wiring can be driven without booting the custom element (it needs
// attachInternals, which happy-dom does not have).
vi.mock('./nldd/NlddMarkdownEditor.vue', () => ({
  default: defineComponent({
    name: 'NlddMarkdownEditor',
    props: [
      'value', 'onChange', 'onReady', 'onKeyDown', 'placeholder', 'readOnly',
      'accessibleLabel', 'mentions', 'channels', 'notesMarks', 'rows', 'mentionUnavailableHint',
    ],
    setup(props) {
      return () =>
        h('textarea', {
          'data-testid': 'editor',
          value: props.value,
          'data-mentions': props.mentions ? 'on' : 'off',
          'data-channels': props.channels ? 'on' : 'off',
          'data-notes-marks': props.notesMarks ? 'on' : 'off',
          'data-mention-hint': props.mentionUnavailableHint ?? '',
          onInput: (e: Event) => props.onChange?.((e.target as HTMLTextAreaElement).value),
          onKeydown: (e: KeyboardEvent) => props.onKeyDown?.(e),
        });
    },
    mounted() {
      (this.$props as { onReady?: (e: unknown) => void }).onReady?.(fakeEditor);
    },
  }),
}));

vi.mock('./FormatToolbar.vue', () => ({
  default: defineComponent({
    name: 'FormatToolbar',
    props: ['editor', 'onAttach', 'notesMarks'],
    emits: ['open-link', 'open-emoji'],
    setup(props, { emit }) {
      // No handler, no paperclip - the rule the real toolbar applies.
      return () =>
        h('div', [
          props.onAttach
            ? h('button', { 'data-testid': 'tb-attach', onClick: () => (props.onAttach as () => void)() }, 'attach')
            : null,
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
    const w = mount(MessageEditor, { props: { value: '', accessibleLabel: 'X' } });
    await w.get('[data-testid="editor"]').setValue('hallo');
    expect(w.emitted('change')?.at(-1)).toEqual(['hallo']);
  });

  it('emits submit on Ctrl/Cmd+Enter', async () => {
    const w = mount(MessageEditor, { props: { value: 'x', accessibleLabel: 'X' } });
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
    const w = mount(MessageEditor, { props: { value: '', accessibleLabel: 'X' } });
    expect(w.find('[data-testid="linkbar"]').exists()).toBe(false);
    await w.get('[data-testid="editor"]').trigger('keydown', { key: 'k', ctrlKey: true });
    expect(w.find('[data-testid="linkbar"]').exists()).toBe(true);
  });

  it('shows the paperclip only when an attach handler is given, and calls it', async () => {
    const bare = mount(MessageEditor, { props: { value: '', accessibleLabel: 'X' } });
    expect(bare.find('[data-testid="tb-attach"]').exists()).toBe(false);

    const onAttach = vi.fn();
    const w = mount(MessageEditor, { props: { value: '', accessibleLabel: 'X', onAttach } });
    await w.get('[data-testid="tb-attach"]').trigger('click');
    expect(onAttach).toHaveBeenCalledTimes(1);
  });

  it('does not open popups while disabled', async () => {
    const w = mount(MessageEditor, { props: { value: '', accessibleLabel: 'X', disabled: true } });
    await w.get('[data-testid="editor"]').trigger('keydown', { key: 'k', ctrlKey: true });
    expect(w.find('[data-testid="linkbar"]').exists()).toBe(false);
  });

  it('enables mentions only when a source is given', () => {
    const without = mount(MessageEditor, { props: { value: '', accessibleLabel: 'X' } });
    expect(without.get('[data-testid="editor"]').attributes('data-mentions')).toBe('off');
    const withSource = mount(MessageEditor, {
      props: {
        value: '',
        accessibleLabel: 'X',
        mentions: { fetch: () => Promise.resolve([]), accountId: 'acc-1' },
      },
    });
    expect(withSource.get('[data-testid="editor"]').attributes('data-mentions')).toBe('on');
  });

  it('enables the channel typeahead only when a source is given', () => {
    const without = mount(MessageEditor, { props: { value: '', accessibleLabel: 'X' } });
    expect(without.get('[data-testid="editor"]').attributes('data-channels')).toBe('off');
    const withSource = mount(MessageEditor, {
      props: {
        value: '',
        accessibleLabel: 'X',
        channels: { fetch: () => Promise.resolve([]) },
      },
    });
    expect(withSource.get('[data-testid="editor"]').attributes('data-channels')).toBe('on');
  });

  it('forwards the mention hint, and defaults to none', () => {
    const without = mount(MessageEditor, { props: { value: '', accessibleLabel: 'X' } });
    expect(without.get('[data-testid="editor"]').attributes('data-mention-hint')).toBe('');
    const withHint = mount(MessageEditor, {
      props: { value: '', accessibleLabel: 'X', mentionUnavailableHint: 'Kies eerst een kanaal bij Aan' },
    });
    expect(withHint.get('[data-testid="editor"]').attributes('data-mention-hint')).toBe(
      'Kies eerst een kanaal bij Aan',
    );
  });

  it('turns the notes-only marks on for both the editor and the toolbar', () => {
    const off = mount(MessageEditor, { props: { value: '', accessibleLabel: 'X' } });
    expect(off.get('[data-testid="editor"]').attributes('data-notes-marks')).toBe('off');
    expect(off.findComponent({ name: 'FormatToolbar' }).props('notesMarks')).toBe(false);

    const notes = mount(MessageEditor, {
      props: { value: '', accessibleLabel: 'X', notesMarks: true },
    });
    expect(notes.get('[data-testid="editor"]').attributes('data-notes-marks')).toBe('on');
    expect(notes.findComponent({ name: 'FormatToolbar' }).props('notesMarks')).toBe(true);
  });

  it('inserts a picked emoji at the caret', async () => {
    fakeEditor.insertAtCursor.mockClear();
    const w = mount(MessageEditor, { props: { value: '', accessibleLabel: 'X' } });
    await w.get('[data-testid="tb-emoji"]').trigger('click');
    expect(w.find('[data-testid="emoji"]').exists()).toBe(true);
    w.findComponent({ name: 'EmojiPicker' }).vm.$emit('select', { name: 'zap', unicode: '⚡' });
    expect(fakeEditor.insertAtCursor).toHaveBeenCalledWith('⚡');
  });

  it('inserts a custom emoji as :name: and a space, offering the mentions account', async () => {
    fakeEditor.insertAtCursor.mockClear();
    const w = mount(MessageEditor, {
      props: {
        value: '',
        accessibleLabel: 'X',
        mentions: { fetch: async () => [], accountId: 'acc-1' },
      },
    });
    await w.get('[data-testid="tb-emoji"]').trigger('click');
    expect(w.get('[data-testid="emoji"]').attributes('account-id')).toBe('acc-1');
    w.findComponent({ name: 'EmojiPicker' }).vm.$emit('select', { name: 'partyparrot', unicode: null });
    expect(fakeEditor.insertAtCursor).toHaveBeenCalledWith(':partyparrot: ');
  });

  // The element sizes its typing surface from `rows`, not from CSS on the box.
  it('passes rows through to the editor', () => {
    const dflt = mount(MessageEditor, { props: { value: '', accessibleLabel: 'X' } });
    expect(dflt.findComponent({ name: 'NlddMarkdownEditor' }).props('rows')).toBe(2);
    const roomy = mount(MessageEditor, { props: { value: '', accessibleLabel: 'X', rows: 5 } });
    expect(roomy.findComponent({ name: 'NlddMarkdownEditor' }).props('rows')).toBe(5);
  });

  it('exposes focus()', () => {
    const w = mount(MessageEditor, { props: { value: '', accessibleLabel: 'X' } });
    expect(typeof (w.vm as unknown as { focus: () => void }).focus).toBe('function');
    (w.vm as unknown as { focus: () => void }).focus();
  });
});
