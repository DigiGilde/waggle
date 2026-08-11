// Stepping between cards inside the open modal (j/k) keys NotesEditor by
// card.id, same as ReplyComposer. This file proves two things:
//
// 1. A save still pending (debounced, not yet fired) for card A must not
//    land on card B once the user has already stepped there.
// 2. That pending save must not simply be dropped either - it has to flush
//    against the card it was actually typed for (A), on unmount.
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';

import NotesEditor from './NotesEditor.vue';

vi.mock('../composer/FormatToolbar.vue', () => ({
  default: defineComponent({ name: 'FormatToolbar', setup: () => () => null }),
}));
vi.mock('../composer/LinkBar.vue', () => ({
  default: defineComponent({ name: 'LinkBar', setup: () => () => null }),
}));
vi.mock('../composer/EmojiPicker.vue', () => ({
  default: defineComponent({ name: 'EmojiPicker', setup: () => () => null }),
}));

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

async function waitForTiptap() {
  await new Promise((resolve) => setTimeout(resolve, 200));
}

describe('NotesEditor stepping (keyed remount on card change)', () => {
  it("does not let card A's pending save land on card B", async () => {
    const saves: SaveCall[] = [];
    const { wrapper, cardId } = mountHost(saves);
    await waitForTiptap();

    const notesEditor = wrapper.findComponent(NotesEditor);
    notesEditor.vm.editor?.commands.setContent('typed on A', { emitUpdate: true });
    await wrapper.vm.$nextTick();

    // Step to B well within the 500ms debounce window.
    cardId.value = 'card-B';
    await wrapper.vm.$nextTick();
    await waitForTiptap();

    const wrongTarget = saves.find(([id, md]) => id === 'card-B' && md.includes('typed on A'));
    expect(wrongTarget).toBeUndefined();
  });

  it("flushes card A's pending save against A instead of dropping it", async () => {
    const saves: SaveCall[] = [];
    const { wrapper, cardId } = mountHost(saves);
    await waitForTiptap();

    const notesEditor = wrapper.findComponent(NotesEditor);
    notesEditor.vm.editor?.commands.setContent('typed on A', { emitUpdate: true });
    await wrapper.vm.$nextTick();

    cardId.value = 'card-B';
    await wrapper.vm.$nextTick();

    const savedForA = saves.find(([id, md]) => id === 'card-A' && md.includes('typed on A'));
    expect(savedForA).toBeDefined();
  });
});
