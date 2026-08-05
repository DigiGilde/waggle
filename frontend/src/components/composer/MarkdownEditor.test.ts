import type { Editor } from '@tiptap/core';
import { mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import { describe, expect, it } from 'vitest';

import { MD_MM_FIXTURES } from '../../test-fixtures/markdown-mm-compat';
import MarkdownEditor from './MarkdownEditor.vue';

describe('MarkdownEditor - markdown round-trip', () => {
  for (const fixture of MD_MM_FIXTURES) {
    it(`roundtrips: ${fixture.name}`, async () => {
      let latest = '';

      const Harness = defineComponent({
        setup() {
          const value = ref(fixture.markdown);
          function handleChange(md: string) {
            latest = md;
            value.value = md;
          }
          return { value, handleChange };
        },
        template: `<MarkdownEditor :value="value" :onChange="handleChange" />`,
        components: { MarkdownEditor },
      });

      mount(Harness);

      // Wait for tiptap to initialise and fire onCreate
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(latest).toBe(fixture.expectedRoundTrip);
    });
  }
});

describe('MarkdownEditor - onUpdate after edit', () => {
  it('emits onChange when editor content changes after mount', async () => {
    const emissions: string[] = [];
    let capturedEditor: Editor | null = null;

    mount(MarkdownEditor, {
      props: {
        value: 'hallo',
        onChange: (md: string) => emissions.push(md),
        onReady: (editor: Editor) => {
          capturedEditor = editor;
        },
      },
    });

    // Wait for initial onCreate emit (which also calls onReady)
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(capturedEditor).not.toBeNull();
    expect(emissions.length).toBeGreaterThanOrEqual(1);

    const initialCount = emissions.length;

    // Drive content change via ProseMirror's real transaction pipeline --
    // no DOM manipulation needed, works correctly in happy-dom.
    capturedEditor!.commands.setContent('gewijzigd', { emitUpdate: true });

    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(emissions.length).toBeGreaterThan(initialCount);
    expect(emissions[emissions.length - 1]).toContain('gewijzigd');
  });

  it('names the editable as a multiline textbox when an aria-label is set', async () => {
    const wrapper = mount(MarkdownEditor, {
      props: {
        value: '',
        ariaLabel: 'Bericht',
        onChange: () => {},
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 200));

    const editable = wrapper.get('.md-prose');
    expect(editable.attributes('aria-label')).toBe('Bericht');
    expect(editable.attributes('role')).toBe('textbox');
    expect(editable.attributes('aria-multiline')).toBe('true');
  });

  it('does not mark a read-only render as a textbox', async () => {
    const wrapper = mount(MarkdownEditor, {
      props: {
        value: 'gelezen',
        ariaLabel: 'Bericht',
        readOnly: true,
        onChange: () => {},
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 200));

    const editable = wrapper.get('.md-prose');
    expect(editable.attributes('aria-label')).toBe('Bericht');
    expect(editable.attributes('role')).toBeUndefined();
  });
});
