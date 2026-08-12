import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

// MessageEditor -> a textarea that emits the two events NotesEditor listens to.
// The editor itself is covered by MessageEditor.test.ts; what is under test here
// is the debounced auto-save around it.
vi.mock('../composer/MessageEditor.vue', () => ({
  default: defineComponent({
    name: 'MessageEditor',
    props: ['value', 'placeholder', 'accessibleLabel', 'notesMarks', 'onAttach', 'rows'],
    emits: ['change', 'submit'],
    setup(props, { emit }) {
      return () =>
        h('textarea', {
          'data-testid': 'editor',
          value: props.value,
          'data-notes-marks': props.notesMarks ? 'on' : 'off',
          onInput: (e: Event) => emit('change', (e.target as HTMLTextAreaElement).value),
          onKeydown: (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') emit('submit');
          },
        });
    },
  }),
}));

import NotesEditor from './NotesEditor.vue';

function type(wrapper: ReturnType<typeof mount>, text: string) {
  const field = wrapper.get('[data-testid="editor"]');
  (field.element as HTMLTextAreaElement).value = text;
  return field.trigger('input');
}

describe('NotesEditor', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('saves 500 ms after the last keystroke, once', async () => {
    const onSave = vi.fn();
    const w = mount(NotesEditor, { props: { value: '', cardId: 'card-A', onSave } });

    await type(w, 'aan');
    await type(w, 'aante');
    vi.advanceTimersByTime(499);
    expect(onSave).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith('card-A', 'aante');
  });

  it('does not save text that is already stored', async () => {
    const onSave = vi.fn();
    const w = mount(NotesEditor, { props: { value: 'notitie', cardId: 'card-A', onSave } });

    // The editor reports its value once on mount; that is not an edit.
    await type(w, 'notitie');
    vi.advanceTimersByTime(1000);

    expect(onSave).not.toHaveBeenCalled();
  });

  it('saves immediately on Ctrl/Cmd+Enter instead of waiting out the debounce', async () => {
    const onSave = vi.fn();
    const w = mount(NotesEditor, { props: { value: '', cardId: 'card-A', onSave } });

    await type(w, 'snel');
    await w.get('[data-testid="editor"]').trigger('keydown', { key: 'Enter', ctrlKey: true });

    expect(onSave).toHaveBeenCalledWith('card-A', 'snel');

    vi.advanceTimersByTime(1000);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('drops a pending save when the parent reloads the card', async () => {
    const onSave = vi.fn();
    const w = mount(NotesEditor, { props: { value: 'oud', cardId: 'card-A', onSave } });

    await type(w, 'half getypt');
    await w.setProps({ value: 'van de server' });
    vi.advanceTimersByTime(1000);

    expect(onSave).not.toHaveBeenCalled();
    expect((w.get('[data-testid="editor"]').element as HTMLTextAreaElement).value)
      .toBe('van de server');
  });

  // The debounce timer dies with the instance, so dropping it would lose what
  // the user typed - CardDetailsModal remounts this component per card.
  it('flushes a pending save on unmount instead of dropping it', async () => {
    const onSave = vi.fn();
    const w = mount(NotesEditor, { props: { value: '', cardId: 'card-A', onSave } });

    await type(w, 'nog niet opgeslagen');
    w.unmount();

    expect(onSave).toHaveBeenCalledWith('card-A', 'nog niet opgeslagen');
    vi.advanceTimersByTime(1000);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('turns on the notes-only marks and asks for no attachment button', () => {
    const w = mount(NotesEditor, { props: { value: '', cardId: 'card-A', onSave: vi.fn() } });
    expect(w.get('[data-testid="editor"]').attributes('data-notes-marks')).toBe('on');
    expect(w.findComponent({ name: 'MessageEditor' }).props('onAttach')).toBeUndefined();
  });

  it('shows the last save error', () => {
    const w = mount(NotesEditor, { props: { value: '', cardId: 'card-A', onSave: vi.fn(), error: 'geen verbinding' } });
    const alert = w.get('[role="alert"]');
    expect(alert.text()).toContain('geen verbinding');
  });
});
