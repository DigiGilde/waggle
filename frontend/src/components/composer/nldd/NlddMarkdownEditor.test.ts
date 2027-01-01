import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import { retryTextEditor, textEditorFailed, textEditorLoaded } from './loadTextEditor';
import NlddMarkdownEditor from './NlddMarkdownEditor.vue';

const { record } = vi.hoisted(() => ({ record: vi.fn() }));

// The element needs attachInternals, which happy-dom lacks; left undefined, the
// tag stays a plain element that still carries the listeners.
vi.mock('./loadTextEditor', async () => {
  const { shallowRef } = await import('vue');
  return {
    textEditorLoaded: shallowRef(true),
    textEditorFailed: shallowRef(false),
    loadTextEditor: vi.fn(),
    retryTextEditor: vi.fn(),
  };
});
vi.mock('./composerTypeaheads', () => ({ composerTypeaheads: () => [], recordTypeaheadChoice: record }));
vi.mock('../../../api/hooks', () => ({ useSettings: () => ({ data: ref(undefined) }) }));
vi.mock('../../../api/customEmoji', () => ({ useCustomEmoji: () => ({ data: ref(undefined) }) }));

beforeEach(() => {
  textEditorLoaded.value = true;
  textEditorFailed.value = false;
});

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

describe('NlddMarkdownEditor before the editor is loaded', () => {
  function mountEarly() {
    textEditorLoaded.value = false;
    const onChange = vi.fn();
    const onReady = vi.fn();
    const wrapper = mount(NlddMarkdownEditor, {
      props: { value: 'concept', onChange, onReady },
      attachTo: document.body,
    });
    return { wrapper, onChange, onReady };
  }

  it('shows that it loads, and starts on the value of that moment', async () => {
    const { wrapper, onChange, onReady } = mountEarly();
    expect(wrapper.get('nldd-activity-indicator').attributes('text')).toBe('Editor laden...');
    await wrapper.setProps({ value: 'concept van de server' });
    expect(onReady).not.toHaveBeenCalled();

    textEditorLoaded.value = true;
    await flushPromises();
    const editor = wrapper.get('waggle-text-editor').element as HTMLElement & { value: string };
    expect(editor.value).toBe('concept van de server');
    expect(onReady).toHaveBeenCalledWith(editor);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(wrapper.find('nldd-activity-indicator').exists()).toBe(false);
    wrapper.unmount();
  });

  it('offers to try again after a failure, and keeps the value', async () => {
    const { wrapper } = mountEarly();
    textEditorFailed.value = true;
    await flushPromises();
    const text = () => wrapper.get('nldd-banner').attributes('supporting-text');
    expect(text()).toBe('Controleer je verbinding en probeer het opnieuw.');
    await wrapper.setProps({ reloadWarning: 'Sla eerst op.' });
    expect(text()).toBe('Controleer je verbinding en probeer het opnieuw. Sla eerst op.');
    await wrapper.get('nldd-button').trigger('click');
    expect(retryTextEditor).toHaveBeenCalledTimes(1);
    expect(wrapper.props('value')).toBe('concept');
    wrapper.unmount();
  });
});
