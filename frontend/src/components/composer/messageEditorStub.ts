/**
 * Stand-in for MessageEditor in component tests.
 *
 * The real one reaches `<waggle-text-editor>`, which needs `attachInternals`
 * (happy-dom has none) and re-registers the `nldd-*` tags test-setup stubs.
 * Same reason MessageEditor.test.ts mocks NlddMarkdownEditor.
 */
import { defineComponent, h } from 'vue';

export default defineComponent({
  name: 'MessageEditorStub',
  props: {
    value: { type: String, default: '' },
    accessibleLabel: { type: String, default: '' },
    placeholder: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
  },
  emits: ['change', 'submit'],
  setup(props, { slots, emit, expose }) {
    expose({ focus: () => {} });
    return () =>
      h('div', { 'data-testid': 'message-editor' }, [
        h('textarea', {
          'aria-label': props.accessibleLabel,
          value: props.value,
          disabled: props.disabled,
          onInput: (e: Event) => emit('change', (e.target as HTMLTextAreaElement).value),
        }),
        slots.between?.(),
        slots.actions?.(),
      ]);
  },
});
