import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';

// Same mock seam as NotesEditor.test.ts: typing is a `change` emit.
vi.mock('../composer/MessageEditor.vue', () => ({
  default: defineComponent({
    name: 'MessageEditor',
    props: ['value', 'placeholder', 'accessibleLabel', 'notesMarks', 'rows'],
    emits: ['change', 'submit'],
    setup(props, { emit }) {
      return () =>
        h('textarea', {
          'data-testid': 'editor',
          value: props.value,
          onInput: (e: Event) => emit('change', (e.target as HTMLTextAreaElement).value),
        });
    },
  }),
}));

import NotesEditor from './NotesEditor.vue';

type SaveCall = [cardId: string, markdown: string];

// Host mirrors CardDetailsModal's real wiring: NotesEditor keyed by cardId,
// so switching cardId is a real unmount+remount of the notes section, not a
// prop update on the same instance.
function mountHost(saves: SaveCall[]) {
  const cardId = ref('card-A');
  const Host = defineComponent({
    setup() {
      function onSave(id: string, md: string) {
        saves.push([id, md]);
      }
      return () =>
        h(NotesEditor, {
          key: cardId.value,
          cardId: cardId.value,
          value: '',
          onSave,
        });
    },
  });
  const wrapper = mount(Host);
  return { wrapper, cardId };
}

async function type(wrapper: ReturnType<typeof mount>, text: string) {
  const field = wrapper.get('[data-testid="editor"]');
  (field.element as HTMLTextAreaElement).value = text;
  await field.trigger('input');
}

describe('NotesEditor stepping (keyed remount on card change)', () => {
  it("does not let card A's pending save land on card B", async () => {
    const saves: SaveCall[] = [];
    const { wrapper, cardId } = mountHost(saves);

    await type(wrapper, 'typed on A');

    // Step to B well within the 500ms debounce window.
    cardId.value = 'card-B';
    await wrapper.vm.$nextTick();

    const wrongTarget = saves.find(([id, md]) => id === 'card-B' && md.includes('typed on A'));
    expect(wrongTarget).toBeUndefined();
  });

  it("flushes card A's pending save against A instead of dropping it", async () => {
    const saves: SaveCall[] = [];
    const { wrapper, cardId } = mountHost(saves);

    await type(wrapper, 'typed on A');

    cardId.value = 'card-B';
    await wrapper.vm.$nextTick();

    const savedForA = saves.find(([id, md]) => id === 'card-A' && md.includes('typed on A'));
    expect(savedForA).toBeDefined();
  });
});
