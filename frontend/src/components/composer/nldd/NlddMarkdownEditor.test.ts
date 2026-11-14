import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import NlddMarkdownEditor from './NlddMarkdownEditor.vue';

const { record } = vi.hoisted(() => ({ record: vi.fn() }));

// The element needs attachInternals, which happy-dom lacks; left undefined, the
// tag stays a plain element that still carries the listeners.
vi.mock('./WaggleTextEditor', () => ({}));
vi.mock('./composerTypeaheads', () => ({ composerTypeaheads: () => [], recordTypeaheadChoice: record }));
vi.mock('../../../api/hooks', () => ({ useSettings: () => ({ data: ref(undefined) }) }));
vi.mock('../../../api/customEmoji', () => ({ useCustomEmoji: () => ({ data: ref(undefined) }) }));

describe('NlddMarkdownEditor', () => {
  // A listener under a stale event name fails silently: recent picks stop
  // rising to the top of the lists.
  it('records the pick of a typeahead event', () => {
    const wrapper = mount(NlddMarkdownEditor, { props: { value: '', onChange: () => {} } });
    const candidate = { id: 'rocket', text: 'rocket' };
    wrapper.find('waggle-text-editor').element.dispatchEvent(
      new CustomEvent('typeahead', {
        detail: { trigger: ':', candidate, from: 0, to: 1 },
        bubbles: true,
        composed: true,
      }),
    );
    expect(record).toHaveBeenCalledWith(candidate);
  });
});
