import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import FormatToolbar from './FormatToolbar.vue';
import type { WaggleTextEditor } from './nldd/WaggleTextEditor';

/**
 * The `nldd-*` elements are the bare stubs from test-setup, so these are
 * assertions about which buttons the toolbar renders, not about how NLDD paints
 * them.
 */

/** Enough of the element for the toolbar's `recompute()` to run. */
function fakeEditor(over: Partial<Record<string, unknown>> = {}): WaggleTextEditor {
  return {
    getState: () => ({ active: {}, canIndent: false, canOutdent: false }),
    isTaskLine: () => false,
    isUnderlineActive: () => false,
    isHighlightActive: () => false,
    addEventListener: () => {},
    removeEventListener: () => {},
    ...over,
  } as unknown as WaggleTextEditor;
}

function buttons(w: ReturnType<typeof mount>, testid: string) {
  return w.findAll(`[data-testid="${testid}"]`);
}

describe('FormatToolbar', () => {
  it('names the editor keys in the button tooltips, never inline in the overflow menu', () => {
    const w = mount(FormatToolbar, { props: { editor: fakeEditor() } });
    for (const key of ['bold', 'italic', 'code', 'link']) {
      expect(w.get(`nldd-icon-button[data-testid="fmt-${key}"]`).attributes('shortcut'), key).toMatch(/^(Ctrl|⌘)\+[BIEK]$/);
    }
    expect(w.findAll('nldd-menu-item[shortcut]')).toHaveLength(0);
  });

  it('renders no paperclip without an attach handler', () => {
    const w = mount(FormatToolbar, { props: { editor: fakeEditor() } });
    expect(buttons(w, 'fmt-attach')).toHaveLength(0);
    // The other two insert actions are unconditional.
    expect(buttons(w, 'fmt-link').length).toBeGreaterThan(0);
    expect(buttons(w, 'fmt-emoji').length).toBeGreaterThan(0);
  });

  it('renders the paperclip and calls the handler when one is given', async () => {
    const onAttach = vi.fn();
    const w = mount(FormatToolbar, { props: { editor: fakeEditor(), onAttach } });
    const attach = buttons(w, 'fmt-attach');
    expect(attach.length).toBeGreaterThan(0);

    await attach[0].trigger('click');
    expect(onAttach).toHaveBeenCalledTimes(1);
  });

  // A button that is inline-only or menu-only is unreachable at one of the two
  // toolbar widths.
  it('gives the paperclip the same presence inline and in the overflow menu', () => {
    const without = mount(FormatToolbar, { props: { editor: fakeEditor() } });
    const withHandler = mount(FormatToolbar, {
      props: { editor: fakeEditor(), onAttach: () => {} },
    });
    const menuItems = (w: ReturnType<typeof mount>) =>
      w.findAll('nldd-menu-item').filter((n) => n.attributes('value') === 'attach').length;

    expect(buttons(without, 'fmt-attach')).toHaveLength(0);
    expect(menuItems(without)).toBe(0);
    expect(buttons(withHandler, 'fmt-attach')).toHaveLength(1);
    expect(menuItems(withHandler)).toBe(1);
  });

  it('enables the nesting buttons only where the editor says nesting is possible', () => {
    const off = mount(FormatToolbar, { props: { editor: fakeEditor() } });
    expect(buttons(off, 'fmt-indent')[0].attributes('disabled')).toBe('true');
    expect(buttons(off, 'fmt-outdent')[0].attributes('disabled')).toBe('true');

    const on = mount(FormatToolbar, {
      props: {
        editor: fakeEditor({ getState: () => ({ active: {}, canIndent: true, canOutdent: false }) }),
      },
    });
    expect(buttons(on, 'fmt-indent')[0].attributes('disabled')).toBe('false');
    expect(buttons(on, 'fmt-outdent')[0].attributes('disabled')).toBe('true');
  });

  it('lights the task button alone on a task line', () => {
    // `- [ ] x` is a bullet list in markdown, so the editor reports both. Two
    // lit buttons read as two constructs on one line.
    const on = mount(FormatToolbar, {
      props: {
        editor: fakeEditor({
          getState: () => ({ active: { bulletList: true }, canIndent: false, canOutdent: false }),
          isTaskLine: () => true,
        }),
      },
    });
    expect(buttons(on, 'fmt-todo')[0].attributes('appearance')).toBe('neutral-tinted');
    expect(buttons(on, 'fmt-bulletList')[0].attributes('appearance')).toBe('neutral-transparent');
  });

  it('lights the list button on a plain list line', () => {
    const on = mount(FormatToolbar, {
      props: {
        editor: fakeEditor({
          getState: () => ({ active: { bulletList: true }, canIndent: false, canOutdent: false }),
        }),
      },
    });
    expect(buttons(on, 'fmt-bulletList')[0].attributes('appearance')).toBe('neutral-tinted');
  });

  // A listener under a stale event name fails silently: the buttons stop
  // following the caret.
  it('follows the editor on its state-change event', async () => {
    let active = {};
    const events = new EventTarget();
    const w = mount(FormatToolbar, {
      props: {
        editor: fakeEditor({
          getState: () => ({ active, canIndent: false, canOutdent: false }),
          addEventListener: events.addEventListener.bind(events),
          removeEventListener: events.removeEventListener.bind(events),
        }),
      },
    });
    expect(buttons(w, 'fmt-bulletList')[0].attributes('appearance')).toBe('neutral-transparent');

    active = { bulletList: true };
    events.dispatchEvent(new CustomEvent('state-change', { bubbles: true, composed: true }));
    await w.vm.$nextTick();
    expect(buttons(w, 'fmt-bulletList')[0].attributes('appearance')).toBe('neutral-tinted');
  });

  it('shows the notes-only marks only when they are enabled', () => {
    const off = mount(FormatToolbar, { props: { editor: fakeEditor() } });
    expect(buttons(off, 'fmt-underline')).toHaveLength(0);
    expect(buttons(off, 'fmt-highlight')).toHaveLength(0);

    const on = mount(FormatToolbar, {
      props: { editor: fakeEditor(), notesMarks: true },
    });
    expect(buttons(on, 'fmt-underline')).toHaveLength(1);
    expect(buttons(on, 'fmt-highlight')).toHaveLength(1);
  });

  // The stubs are bare HTMLElements with no `disabled` property, so Vue falls
  // back to setAttribute and a `false` binding lands as the string "false".
  // In the browser the element is upgraded and takes the property path
  // (measured: attribute null, property false) - so this asserts the binding,
  // not the rendered state.
  // The two breakpoint scales in the stylesheet hang off this class; the widths
  // themselves need real layout and are covered in composer-toolbar-overflow.spec.ts.
  it('marks the toolbar with the variant its overflow breakpoints key on', () => {
    const plain = mount(FormatToolbar, { props: { editor: fakeEditor() } });
    const notes = mount(FormatToolbar, { props: { editor: fakeEditor(), notesMarks: true } });
    const cls = (w: ReturnType<typeof mount>) =>
      w.get('[role="toolbar"]').classes().filter((c) => /vPlain|vNotes/.test(c));
    expect(cls(plain)).toHaveLength(1);
    expect(cls(notes)).toHaveLength(1);
    expect(cls(plain)).not.toEqual(cls(notes));
  });

  it('disables the editor-driven buttons until the element is up', () => {
    const w = mount(FormatToolbar, { props: { editor: null, onAttach: () => {} } });
    expect(buttons(w, 'fmt-bold')[0].attributes('disabled')).toBe('true');
    // The paperclip does not touch the document, so it stays usable.
    expect(buttons(w, 'fmt-attach')[0].attributes('disabled')).toBe('false');
  });
});
