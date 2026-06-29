import type { Editor } from '@tiptap/core';
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';

import MarkdownEditor from './MarkdownEditor.vue';
import { MentionSuggest, type MentionFetcher } from './extensions/mentionSuggest';
import type { MentionCandidate } from '../../types/api';

vi.mock('@floating-ui/dom', () => ({
  computePosition: vi.fn().mockResolvedValue({
    x: 0,
    y: 0,
    placement: 'bottom-start',
    strategy: 'absolute',
    middlewareData: {},
  }),
  autoUpdate: vi.fn(() => () => {
    /* no-op cleanup */
  }),
  offset: vi.fn(() => ({ name: 'offset', fn: () => ({}) })),
  flip: vi.fn(() => ({ name: 'flip', fn: () => ({}) })),
  shift: vi.fn(() => ({ name: 'shift', fn: () => ({}) })),
}));

const SAMPLE: MentionCandidate[] = [
  { id: 'u-1', username: 'alice', display_name: 'Alice A', avatar_version: 1700000000000 },
  { id: 'u-2', username: 'bob', display_name: 'Bob B', avatar_version: 0 },
];

function mountEditor(
  fetcher: MentionFetcher,
  accountId: string | null = 'acc-1',
): Promise<Editor> {
  return new Promise((resolve) => {
    const Harness = defineComponent({
      setup() {
        const value = ref('');
        const extras = [MentionSuggest.configure({ fetch: fetcher, accountId })];
        function handleChange(md: string) {
          value.value = md;
        }
        function handleReady(editor: Editor) {
          resolve(editor);
        }
        return { value, handleChange, handleReady, extras };
      },
      template: `<MarkdownEditor :value="value" :onChange="handleChange" :onReady="handleReady" :extraExtensions="extras" />`,
      components: { MarkdownEditor },
    });
    mount(Harness);
  });
}

function typeInEditor(editor: Editor, text: string) {
  for (const ch of text) {
    const { from, to } = editor.state.selection;
    const view = editor.view;
    const deflt = () => view.state.tr.insertText(ch, from, to);
    const handled = view.someProp('handleTextInput', (fn) => fn(view, from, to, ch, deflt));
    if (!handled) {
      view.dispatch(deflt());
    }
  }
}

function findDropdown(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '[role="listbox"][aria-label="Mention-suggesties"]',
  );
}

function listItems(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[role="option"]'));
}

async function waitFor(fn: () => void, { timeout = 1500 } = {}): Promise<void> {
  const start = Date.now();
  let lastErr: unknown;
  while (Date.now() - start < timeout) {
    try {
      fn();
      return;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 30));
    }
  }
  throw lastErr;
}

describe('@mention autocomplete', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
  });
  afterEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
  });

  it('prefills channel members on a bare `@` (empty query)', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue(SAMPLE);
    const editor = await mountEditor(fetcher);
    typeInEditor(editor, '@');
    await waitFor(() => {
      const d = findDropdown();
      expect(d).not.toBeNull();
      const items = listItems(d!);
      expect(items.length).toBe(2);
      expect(items[0].textContent).toContain('Alice A');
    });
    expect(fetcher).toHaveBeenCalledWith('');
  });

  it('orders a recently-mentioned member first in the bare-`@` prefill', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue(SAMPLE);
    const editor = await mountEditor(fetcher);
    // Pick bob via the search path so he is recorded as recent.
    typeInEditor(editor, '@bo');
    let dropdown!: HTMLElement;
    await waitFor(() => {
      dropdown = findDropdown()!;
      expect(listItems(dropdown).length).toBeGreaterThan(0);
    });
    const bob = listItems(dropdown).find((li) => li.textContent?.includes('Bob B'))!;
    bob.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await waitFor(() => expect(editor.getText()).toContain('@bob '));

    // A fresh bare `@` puts the recent (bob) ahead of MM's order (alice first).
    typeInEditor(editor, '@');
    await waitFor(() => {
      const items = listItems(findDropdown()!);
      expect(items.length).toBe(2);
      expect(items[0].textContent).toContain('Bob B');
    });
  });

  it('fetches and renders candidates once a query is typed', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue(SAMPLE);
    const editor = await mountEditor(fetcher);
    typeInEditor(editor, '@al');
    await waitFor(() => {
      const d = findDropdown();
      expect(d).not.toBeNull();
      const items = listItems(d!);
      expect(items.length).toBe(2);
      expect(items[0].textContent).toContain('Alice A');
      expect(items[0].textContent).toContain('@alice');
    });
    expect(fetcher).toHaveBeenCalledWith('al');
  });

  it('renders the avatar with the ?v= cache-buster + account_id', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue(SAMPLE);
    const editor = await mountEditor(fetcher, 'acc-9');
    typeInEditor(editor, '@al');
    await waitFor(() => {
      const d = findDropdown();
      const img = d?.querySelector('img');
      expect(img).toBeTruthy();
      expect(img!.getAttribute('src')).toBe(
        '/api/mm/avatar/u-1?v=1700000000000&account_id=acc-9',
      );
    });
  });

  it('renders initials (no img) when no account is available', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue(SAMPLE);
    const editor = await mountEditor(fetcher, null);
    typeInEditor(editor, '@al');
    await waitFor(() => {
      const d = findDropdown();
      const firstItem = listItems(d!)[0];
      expect(firstItem.querySelector('img')).toBeNull();
      // initials('Alice A') -> 'AA'
      expect(firstItem.textContent).toContain('AA');
    });
  });

  it('inserts `@username ` (trailing space) on click', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue(SAMPLE);
    const editor = await mountEditor(fetcher);
    typeInEditor(editor, '@al');
    let dropdown!: HTMLElement;
    await waitFor(() => {
      const d = findDropdown();
      expect(d).not.toBeNull();
      dropdown = d!;
      expect(listItems(dropdown).length).toBeGreaterThan(0);
    });
    listItems(dropdown)[0].dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
    );
    await waitFor(() => {
      expect(editor.getText()).toBe('@alice ');
    });
  });

  it('shows an error-state row when the fetch rejects', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockRejectedValue(new Error('401'));
    const editor = await mountEditor(fetcher);
    typeInEditor(editor, '@al');
    await waitFor(() => {
      const d = findDropdown();
      expect(d).not.toBeNull();
      expect(d!.textContent).toContain('Mattermost-verbinding verlopen');
    });
  });

  it('shows a channel-scoped "no results" state for an empty candidate list', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue([]);
    const editor = await mountEditor(fetcher);
    typeInEditor(editor, '@zzz');
    await waitFor(() => {
      const d = findDropdown();
      expect(d).not.toBeNull();
      expect(d!.textContent).toContain('Geen personen in dit kanaal gevonden');
    });
  });

  it('shows the prefill footer only when more channel members exist than shown', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      id: `u-${i}`,
      username: `user${i}`,
      display_name: `User ${i}`,
      avatar_version: 0,
    }));
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue(many);
    const editor = await mountEditor(fetcher);
    typeInEditor(editor, '@');
    await waitFor(() => {
      const d = findDropdown();
      expect(d).not.toBeNull();
      expect(listItems(d!).length).toBe(8);
      expect(d!.textContent).toContain('Typ een naam om verder te zoeken in dit kanaal');
    });
  });

  it('omits the prefill footer when the whole channel fits in the list', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue(SAMPLE);
    const editor = await mountEditor(fetcher);
    typeInEditor(editor, '@');
    await waitFor(() => {
      const d = findDropdown();
      expect(d).not.toBeNull();
      expect(listItems(d!).length).toBe(2);
    });
    expect(findDropdown()!.textContent).not.toContain('Typ een naam om verder te zoeken');
  });

  it('falls back to initials when the avatar fails to load', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue(SAMPLE);
    const editor = await mountEditor(fetcher);
    typeInEditor(editor, '@al');
    let firstItem!: HTMLElement;
    await waitFor(() => {
      const d = findDropdown();
      expect(d).not.toBeNull();
      firstItem = listItems(d!)[0];
      expect(firstItem.querySelector('img')).toBeTruthy();
    });
    firstItem.querySelector('img')!.dispatchEvent(new Event('error'));
    await waitFor(() => {
      expect(firstItem.querySelector('img')).toBeNull();
      const fb = firstItem.querySelector('[aria-hidden="true"]');
      // initials('Alice A') -> 'AA'
      expect(fb?.textContent).toBe('AA');
    });
  });

  it('closes the dropdown on a pointerdown outside editor and dropdown', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue(SAMPLE);
    const editor = await mountEditor(fetcher);
    typeInEditor(editor, '@al');
    await waitFor(() => expect(findDropdown()).not.toBeNull());

    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));

    await waitFor(() => expect(findDropdown()).toBeNull());
  });

  it('keeps the query across a space so a full name can be typed', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue(SAMPLE);
    const editor = await mountEditor(fetcher);
    typeInEditor(editor, '@anne schuth');
    await waitFor(() => {
      expect(fetcher).toHaveBeenCalledWith('anne schuth');
    });
  });

  it('listbox + options carry correct ARIA roles', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue(SAMPLE);
    const editor = await mountEditor(fetcher);
    typeInEditor(editor, '@al');
    await waitFor(() => {
      const d = findDropdown();
      expect(d).not.toBeNull();
      expect(d!.getAttribute('role')).toBe('listbox');
      const items = listItems(d!);
      expect(items.length).toBe(2);
      const selected = items.filter((li) => li.getAttribute('aria-selected') === 'true');
      expect(selected.length).toBe(1);
    });
  });

  it('wires combobox ARIA on the editor and clears it on teardown', async () => {
    const fetcher = vi.fn<MentionFetcher>().mockResolvedValue(SAMPLE);
    const editor = await mountEditor(fetcher);
    const dom = editor.view.dom as HTMLElement;
    typeInEditor(editor, '@al');
    let dropdown!: HTMLElement;
    await waitFor(() => {
      dropdown = findDropdown()!;
      const opts = listItems(dropdown);
      expect(opts.length).toBe(2);
      expect(dom.getAttribute('aria-haspopup')).toBe('listbox');
      expect(dom.getAttribute('aria-expanded')).toBe('true');
      expect(dom.getAttribute('aria-controls')).toBe(dropdown.id);
      expect(dom.getAttribute('aria-activedescendant')).toBe(opts[0].id);
      expect(dropdown.getAttribute('aria-live')).toBe('polite');
    });

    listItems(dropdown)[0].dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
    );
    await waitFor(() => {
      expect(editor.getText()).toContain('@alice ');
      expect(dom.getAttribute('aria-haspopup')).toBeNull();
      expect(dom.getAttribute('aria-expanded')).toBeNull();
      expect(dom.getAttribute('aria-activedescendant')).toBeNull();
    });
  });
});
