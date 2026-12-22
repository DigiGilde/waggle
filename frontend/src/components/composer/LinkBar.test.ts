import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { GFM } from '@lezer/markdown';
import { mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import LinkBar from './LinkBar.vue';
import { applyLink, linkAt, removeLink } from './nldd/linkCommands';
import type { WaggleTextEditor } from './nldd/WaggleTextEditor';

// CodeMirror stops parsing when a Date.now() budget runs out; a frozen clock
// makes the tree depend on the document, not on how busy the machine is.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

/**
 * A real CodeMirror view behind the three methods LinkBar calls. The custom
 * element itself cannot boot here (it needs `attachInternals`, which happy-dom
 * does not have), but the commands are the production ones, so the assertions
 * below are on the markdown the user would actually end up with.
 */
function makeEditor(doc = 'klik hier', anchor = 0, head = doc.length) {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: [markdown({ extensions: GFM })],
    }),
  });
  const editor = {
    linkAtCaret: () => linkAt(view.state),
    applyLink: (input: string) => applyLink(view, input),
    removeLink: () => removeLink(view),
  } as unknown as WaggleTextEditor;
  return { editor, text: () => view.state.doc.toString(), destroy: () => view.destroy() };
}

// nldd-text-field is a stub here: it reports a new value in `detail`.
function typeUrl(wrapper: VueWrapper, value: string) {
  return wrapper.find('nldd-text-field').trigger('input', { detail: { value } });
}

describe('LinkBar', () => {
  it('wraps the selected text in a link on confirm', async () => {
    const { editor, text, destroy } = makeEditor('klik hier');
    const wrapper = mount(LinkBar, { props: { editor } });

    await typeUrl(wrapper, 'https://example.com');
    await wrapper.find('[data-testid="linkbar-apply"]').trigger('click');

    expect(text()).toBe('[klik hier](https://example.com)');
    expect(wrapper.emitted('close')).toBeTruthy();
    destroy();
  });

  it('prefills the URL when the cursor is on an existing link', async () => {
    const { editor, destroy } = makeEditor('[docs](https://old.example.com)', 3, 3);
    const wrapper = mount(LinkBar, { props: { editor } });
    await wrapper.vm.$nextTick();

    expect(wrapper.find('nldd-text-field').attributes('value')).toBe('https://old.example.com');
    destroy();
  });

  it('retargets an existing link instead of nesting one', async () => {
    const { editor, text, destroy } = makeEditor('[docs](https://old.example.com)', 3, 3);
    const wrapper = mount(LinkBar, { props: { editor } });

    await typeUrl(wrapper, 'https://new.example.com');
    await wrapper.find('[data-testid="linkbar-apply"]').trigger('click');

    expect(text()).toBe('[docs](https://new.example.com)');
    destroy();
  });

  it('removes the link when Verwijderen is clicked', async () => {
    const { editor, text, destroy } = makeEditor('[docs](https://old.example.com)', 3, 3);
    const wrapper = mount(LinkBar, { props: { editor } });
    await wrapper.vm.$nextTick();

    await wrapper.find('[data-testid="linkbar-remove"]').trigger('click');

    expect(text()).toBe('docs');
    destroy();
  });

  it('leaves empty brackets ready for the link text when there is nothing to wrap', async () => {
    const { editor, text, destroy } = makeEditor('');
    const wrapper = mount(LinkBar, { props: { editor } });

    await typeUrl(wrapper, 'google.com');
    await wrapper.find('[data-testid="linkbar-apply"]').trigger('click');

    expect(text()).toBe('[](https://google.com)');
    destroy();
  });

  it('makes a bare e-mail address a mailto: link', async () => {
    const { editor, text, destroy } = makeEditor('mail mij');
    const wrapper = mount(LinkBar, { props: { editor } });

    await typeUrl(wrapper, 'sam@example.com');
    await wrapper.find('[data-testid="linkbar-apply"]').trigger('click');

    expect(text()).toBe('[mail mij](mailto:sam@example.com)');
    destroy();
  });

  it('links the word under the cursor when there is no selection', async () => {
    const { editor, text, destroy } = makeEditor('zie google hier', 6, 6);
    const wrapper = mount(LinkBar, { props: { editor } });

    await typeUrl(wrapper, 'google.com');
    await wrapper.find('[data-testid="linkbar-apply"]').trigger('click');

    expect(text()).toBe('zie [google](https://google.com) hier');
    destroy();
  });

  it('emits close on Escape without mutating content', async () => {
    const { editor, text, destroy } = makeEditor('klik hier');
    const wrapper = mount(LinkBar, { props: { editor } });

    await wrapper.find('nldd-text-field').trigger('keydown', { key: 'Escape' });

    expect(wrapper.emitted('close')).toBeTruthy();
    expect(text()).toBe('klik hier');
    destroy();
  });

  it('stops Escape from bubbling (would otherwise close the card modal)', async () => {
    const { editor, destroy } = makeEditor('klik hier');
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    let bubbled = false;
    parent.addEventListener('keydown', (e) => { if (e.key === 'Escape') bubbled = true; });
    const wrapper = mount(LinkBar, { props: { editor }, attachTo: parent });

    await wrapper.find('nldd-text-field').trigger('keydown', { key: 'Escape' });

    expect(bubbled).toBe(false);
    expect(wrapper.emitted('close')).toBeTruthy();
    destroy();
  });
});
