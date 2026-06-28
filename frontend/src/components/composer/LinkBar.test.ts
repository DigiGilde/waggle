import { Editor } from '@tiptap/core';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import { buildExtensions } from './tiptap-extensions';
import LinkBar from './LinkBar.vue';

function makeEditor(content = 'klik hier'): Editor {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return new Editor({
    element: el,
    extensions: buildExtensions({ tasks: false, emoji: false }),
    content,
  });
}

function getMarkdown(editor: Editor): string {
  return (editor.storage as unknown as { markdown: { getMarkdown: () => string } })
    .markdown.getMarkdown();
}

describe('LinkBar', () => {
  it('wraps the selected text in a link on confirm', async () => {
    const editor = makeEditor('klik hier');
    editor.commands.selectAll();
    const wrapper = mount(LinkBar, { props: { editor } });

    await wrapper.find('input').setValue('https://example.com');
    await wrapper.find('[data-testid="linkbar-apply"]').trigger('click');

    expect(getMarkdown(editor)).toBe('[klik hier](https://example.com)');
    expect(wrapper.emitted('close')).toBeTruthy();
    editor.destroy();
  });

  it('prefills the URL when the cursor is on an existing link', async () => {
    const editor = makeEditor('[docs](https://old.example.com)');
    editor.commands.selectAll();
    const wrapper = mount(LinkBar, { props: { editor } });
    await wrapper.vm.$nextTick();

    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('https://old.example.com');
    editor.destroy();
  });

  it('removes the link when Verwijderen is clicked', async () => {
    const editor = makeEditor('[docs](https://old.example.com)');
    editor.commands.selectAll();
    const wrapper = mount(LinkBar, { props: { editor } });
    await wrapper.vm.$nextTick();

    await wrapper.find('[data-testid="linkbar-remove"]').trigger('click');

    expect(getMarkdown(editor)).not.toContain('https://old.example.com');
    expect(getMarkdown(editor)).toContain('docs');
    editor.destroy();
  });

  it('inserts a scheme-normalised link when nothing is selected', async () => {
    const editor = makeEditor('');
    const wrapper = mount(LinkBar, { props: { editor } });

    await wrapper.find('input').setValue('google.com');
    await wrapper.find('[data-testid="linkbar-apply"]').trigger('click');

    expect(getMarkdown(editor)).toBe('[google.com](https://google.com)');
    editor.destroy();
  });

  it('makes a bare e-mail address a mailto: link', async () => {
    const editor = makeEditor('');
    const wrapper = mount(LinkBar, { props: { editor } });

    await wrapper.find('input').setValue('sam@example.com');
    await wrapper.find('[data-testid="linkbar-apply"]').trigger('click');

    expect(getMarkdown(editor)).toBe('[sam@example.com](mailto:sam@example.com)');
    editor.destroy();
  });

  it('links the word under the cursor when there is no selection', async () => {
    const editor = makeEditor('zie google hier');
    // place caret inside "google" (no selection)
    editor.commands.setTextSelection(6);
    const wrapper = mount(LinkBar, { props: { editor } });

    await wrapper.find('input').setValue('google.com');
    await wrapper.find('[data-testid="linkbar-apply"]').trigger('click');

    expect(getMarkdown(editor)).toBe('zie [google](https://google.com) hier');
    editor.destroy();
  });

  it('emits close on Escape without mutating content', async () => {
    const editor = makeEditor('klik hier');
    editor.commands.selectAll();
    const wrapper = mount(LinkBar, { props: { editor } });

    await wrapper.find('input').trigger('keydown', { key: 'Escape' });

    expect(wrapper.emitted('close')).toBeTruthy();
    expect(getMarkdown(editor)).toBe('klik hier');
    editor.destroy();
  });

  it('stops Escape from bubbling (would otherwise close the card modal)', async () => {
    const editor = makeEditor('klik hier');
    editor.commands.selectAll();
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    let bubbled = false;
    parent.addEventListener('keydown', (e) => { if (e.key === 'Escape') bubbled = true; });
    const wrapper = mount(LinkBar, { props: { editor }, attachTo: parent });

    await wrapper.find('input').trigger('keydown', { key: 'Escape' });

    expect(bubbled).toBe(false);
    expect(wrapper.emitted('close')).toBeTruthy();
    editor.destroy();
  });
});
