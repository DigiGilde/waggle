import { Extension } from '@tiptap/core';
import Suggestion, {
  type SuggestionKeyDownProps,
  type SuggestionOptions,
  type SuggestionProps,
} from '@tiptap/suggestion';
import { PluginKey } from '@tiptap/pm/state';
import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
  type ReferenceElement,
} from '@floating-ui/dom';

import type { MentionCandidate } from '../../../types/api';
import { orderByRecent, recordRecentMention } from '../../../lib/recentMentions';
import { overlayHostElement } from '../../../stores/overlayHost';
import { initials } from '../../cards/cardViewUtils';
import dropdownStyles from './mentionSuggest.module.css';

const PLUGIN_KEY = new PluginKey('mention-suggest');

export type MentionFetcher = (query: string) => Promise<MentionCandidate[]>;

export interface MentionSuggestOptions {
  char: string;
  pluginKey: PluginKey;
  /** Resolves channel-scoped candidates. Injected by the composer so the
   * extension stays free of the API/Vue-Query layer. */
  fetch: MentionFetcher | null;
  /** MM account the candidates belong to; required by the avatar proxy.
   * null -> render initials instead of a doomed avatar request. */
  accountId: string | null;
}

interface MentionCommandProps {
  username: string;
}

type LoadState = 'idle' | 'loading' | 'error';

interface DropdownState {
  items: MentionCandidate[];
  selectedIndex: number;
  loadState: LoadState;
  hasQuery: boolean;
  hasMore: boolean;
  command: (props: MentionCommandProps) => void;
  onErrorClick: (() => void) | null;
}

interface DropdownInstance {
  el: HTMLElement;
  list: HTMLElement;
  state: DropdownState;
  inputId: string;
  setItems: (items: MentionCandidate[]) => void;
  setLoadState: (s: LoadState) => void;
  setSelected: (index: number) => void;
  selectCurrent: () => void;
  destroy: () => void;
}

let inputCounter = 0;

function createDropdown(initial: DropdownState, accountId: string | null): DropdownInstance {
  inputCounter += 1;
  const inputId = `mention-suggest-${inputCounter}`;

  const el = document.createElement('div');
  el.className = dropdownStyles.dropdown;
  el.id = inputId;
  el.setAttribute('role', 'listbox');
  el.setAttribute('aria-label', 'Mention-suggesties');
  el.setAttribute('aria-live', 'polite');
  // position:fixed + floating-ui's `fixed` strategy = viewport coordinates.
  // Absolute would resolve against the popup's offsetParent, which is null once
  // it lives inside the modal's display:contents host - the popup then lands
  // hundreds of pixels off, below the fold.
  el.style.position = 'fixed';
  el.style.top = '0';
  el.style.left = '0';
  el.style.zIndex = '1000';

  const list = document.createElement('ul');
  list.className = dropdownStyles.list;
  el.appendChild(list);

  const state: DropdownState = { ...initial };

  function renderMessageRow(cls: string, text: string, spinner = false): HTMLElement {
    const li = document.createElement('li');
    li.className = cls;
    li.setAttribute('role', 'presentation');
    if (spinner) {
      const sp = document.createElement('nldd-activity-indicator');
      sp.className = dropdownStyles.spinner;
      sp.setAttribute('size', '16');
      sp.setAttribute('aria-hidden', 'true');
      li.appendChild(sp);
    }
    li.appendChild(document.createTextNode(text));
    return li;
  }

  function render() {
    list.replaceChildren();
    el.setAttribute('aria-busy', state.loadState === 'loading' ? 'true' : 'false');

    if (state.loadState === 'error') {
      const li = renderMessageRow(
        dropdownStyles.error,
        'Mattermost-verbinding verlopen. Log opnieuw in.',
      );
      li.setAttribute('role', 'option');
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        state.onErrorClick?.();
      });
      list.appendChild(li);
      return;
    }

    if (state.loadState === 'loading') {
      list.appendChild(
        renderMessageRow(dropdownStyles.loading, 'Zoeken...', true),
      );
      return;
    }

    if (state.items.length === 0) {
      // Items render regardless of hasQuery (the bare-`@` prefill has no
      // query); only fall back to a message when there is nothing to show.
      list.appendChild(
        renderMessageRow(
          dropdownStyles.empty,
          state.hasQuery
            ? 'Geen personen in dit kanaal gevonden'
            : 'Begin met typen om iemand te vinden in dit kanaal',
        ),
      );
      return;
    }

    state.items.forEach((entry, index) => {
      const li = document.createElement('li');
      li.className = dropdownStyles.item;
      li.setAttribute('role', 'option');
      li.id = `${inputId}-opt-${index}`;
      const isSelected = index === state.selectedIndex;
      li.setAttribute('aria-selected', String(isSelected));
      if (isSelected) li.classList.add(dropdownStyles.itemSelected);

      function makeAvatarFallback(): HTMLElement {
        const fallback = document.createElement('span');
        fallback.className = dropdownStyles.avatarFallback;
        fallback.setAttribute('aria-hidden', 'true');
        fallback.textContent = initials(entry.display_name || entry.username);
        return fallback;
      }

      // The avatar proxy needs account_id; without it the request would 422,
      // so render initials straight away instead of a doomed <img>.
      let avatar: HTMLElement;
      if (accountId) {
        const img = document.createElement('img');
        img.className = dropdownStyles.avatar;
        img.alt = '';
        img.loading = 'lazy';
        // `?v=` cache-bust: a new MM avatar yields a fresh URL. Empty string
        // when no version is known (still a valid, per-user cache key).
        const v = entry.avatar_version ? String(entry.avatar_version) : '';
        img.src = `/api/mm/avatar/${entry.id}?v=${v}&account_id=${accountId}`;
        img.addEventListener('error', () => {
          img.replaceWith(makeAvatarFallback());
        });
        avatar = img;
      } else {
        avatar = makeAvatarFallback();
      }

      const names = document.createElement('span');
      names.className = dropdownStyles.names;
      const display = document.createElement('span');
      display.className = dropdownStyles.displayName;
      display.textContent = entry.display_name || entry.username;
      const handle = document.createElement('span');
      handle.className = dropdownStyles.username;
      handle.textContent = `@${entry.username}`;
      names.appendChild(display);
      names.appendChild(handle);

      li.appendChild(avatar);
      li.appendChild(names);

      li.addEventListener('mousedown', (e) => {
        // mousedown so the editor's blur does not race with the click.
        e.preventDefault();
        state.selectedIndex = index;
        instance.selectCurrent();
      });

      list.appendChild(li);
    });

    if (!state.hasQuery && state.hasMore) {
      list.appendChild(
        renderMessageRow(
          dropdownStyles.footer,
          'Typ een naam om verder te zoeken in dit kanaal',
        ),
      );
    }
  }

  function setItems(items: MentionCandidate[]) {
    state.items = items;
    state.selectedIndex = 0;
    state.loadState = 'idle';
    render();
  }

  function setLoadState(s: LoadState) {
    state.loadState = s;
    render();
  }

  function setSelected(index: number) {
    if (state.items.length === 0) return;
    const next = ((index % state.items.length) + state.items.length) % state.items.length;
    state.selectedIndex = next;
    render();
    const target = list.querySelector<HTMLElement>(`#${inputId}-opt-${next}`);
    target?.scrollIntoView({ block: 'nearest' });
  }

  function selectCurrent() {
    const entry = state.items[state.selectedIndex];
    if (!entry) return;
    recordRecentMention(entry.username);
    state.command({ username: entry.username });
  }

  function destroy() {
    list.replaceChildren();
    el.remove();
  }

  const instance: DropdownInstance = {
    el,
    list,
    state,
    inputId,
    setItems,
    setLoadState,
    setSelected,
    selectCurrent,
    destroy,
  };

  render();
  return instance;
}

type SuggestionRender = NonNullable<
  SuggestionOptions<MentionCandidate, MentionCommandProps>['render']
>;

function makeVirtualReference(getRect: () => DOMRect | null): ReferenceElement {
  return {
    getBoundingClientRect: () => getRect() ?? new DOMRect(0, 0, 0, 0),
  };
}

function createRender(getOptions: () => MentionSuggestOptions): SuggestionRender {
  return () => {
    let dropdown: DropdownInstance | null = null;
    let cleanupAutoUpdate: (() => void) | null = null;
    let getClientRect: (() => DOMRect | null) | null = null;
    let editorDom: HTMLElement | null = null;
    // Monotonic token so a slow fetch cannot overwrite a newer query's
    // result (request-storm / out-of-order responses).
    let fetchToken = 0;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    // TipTap's onExit only fires when the editor selection leaves the match;
    // a click on something outside the editor (a button, elsewhere on the
    // page) leaves the dropdown orphaned. Dismiss it on any pointerdown that
    // is neither in the dropdown nor in the editor.
    function onDocPointerDown(e: PointerEvent) {
      if (!dropdown) return;
      const target = e.target as Node | null;
      if (target && dropdown.el.contains(target)) return;
      if (target && editorDom && editorDom.contains(target)) return;
      teardown();
    }

    // Editor keeps focus (listbox is in document.body), so SRs need
    // aria-activedescendant on the editor, not DOM focus on the option.
    function syncAria() {
      if (!editorDom) return;
      if (!dropdown) {
        editorDom.removeAttribute('aria-haspopup');
        editorDom.removeAttribute('aria-expanded');
        editorDom.removeAttribute('aria-controls');
        editorDom.removeAttribute('aria-activedescendant');
        return;
      }
      editorDom.setAttribute('aria-haspopup', 'listbox');
      editorDom.setAttribute('aria-expanded', 'true');
      editorDom.setAttribute('aria-controls', dropdown.inputId);
      const { items, selectedIndex } = dropdown.state;
      if (items.length > 0) {
        editorDom.setAttribute(
          'aria-activedescendant',
          `${dropdown.inputId}-opt-${selectedIndex}`,
        );
      } else {
        editorDom.removeAttribute('aria-activedescendant');
      }
    }

    function position(reference: ReferenceElement, popup: HTMLElement) {
      void computePosition(reference, popup, {
        strategy: 'fixed',
        placement: 'bottom-start',
        middleware: [offset(4), flip(), shift({ padding: 8 })],
      })
        .then(({ x, y }) => {
          popup.style.left = `${x}px`;
          popup.style.top = `${y}px`;
        })
        .catch(() => {
          /* layoutless env (jsdom) - ignore */
        });
    }

    function ensure(props: SuggestionProps<MentionCandidate, MentionCommandProps>) {
      if (dropdown) return;
      dropdown = createDropdown({
        items: [],
        selectedIndex: 0,
        loadState: 'idle',
        hasQuery: false,
        hasMore: false,
        command: props.command,
        onErrorClick: () => {
          window.location.href = '/instellingen';
        },
      }, getOptions().accountId);
      // Into the open modal when there is one: a modal <dialog> is in the top
      // layer, which nothing appended to <body> can stack above.
      overlayHostElement().appendChild(dropdown.el);
      editorDom = (props.editor?.view?.dom as HTMLElement | undefined) ?? null;
      document.addEventListener('pointerdown', onDocPointerDown, true);
      syncAria();

      getClientRect = props.clientRect ?? null;
      if (!getClientRect) return;
      const reference = makeVirtualReference(getClientRect);
      cleanupAutoUpdate = autoUpdate(reference, dropdown.el, () => {
        if (dropdown) position(reference, dropdown.el);
      });
    }

    function runQuery(query: string) {
      if (!dropdown) return;
      const trimmed = query.trim();
      const isPrefill = trimmed.length === 0;
      dropdown.state.hasQuery = !isPrefill;

      if (debounceTimer) clearTimeout(debounceTimer);

      const fetcher = getOptions().fetch;
      if (!fetcher) {
        dropdown.setItems([]);
        return;
      }

      const token = ++fetchToken;
      dropdown.setLoadState('loading');
      // No debounce for the bare-`@` prefill (one call); 150ms for typed
      // queries to shield the backend from a keystroke storm. The prefill
      // is reordered recents-first; the live search keeps MM's ranking.
      debounceTimer = setTimeout(
        () => {
          fetcher(trimmed)
            .then((users) => {
              if (token !== fetchToken || !dropdown) return;
              const shown = isPrefill ? orderByRecent(users) : users;
              dropdown.state.hasMore = isPrefill && users.length > shown.length;
              dropdown.setItems(shown);
              syncAria();
            })
            .catch(() => {
              if (token !== fetchToken || !dropdown) return;
              dropdown.setLoadState('error');
            });
        },
        isPrefill ? 0 : 150,
      );
    }

    function teardown() {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = null;
      fetchToken += 1;
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      editorDom?.removeAttribute('aria-haspopup');
      editorDom?.removeAttribute('aria-expanded');
      editorDom?.removeAttribute('aria-controls');
      editorDom?.removeAttribute('aria-activedescendant');
      editorDom = null;
      cleanupAutoUpdate?.();
      cleanupAutoUpdate = null;
      dropdown?.destroy();
      dropdown = null;
      getClientRect = null;
    }

    return {
      onStart(props) {
        ensure(props);
        if (dropdown) dropdown.state.command = props.command;
        runQuery(props.query);
      },
      onUpdate(props) {
        ensure(props);
        if (dropdown) dropdown.state.command = props.command;
        getClientRect = props.clientRect ?? null;
        runQuery(props.query);
      },
      onKeyDown(props: SuggestionKeyDownProps) {
        if (!dropdown) return false;
        const { event } = props;
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          dropdown.setSelected(dropdown.state.selectedIndex + 1);
          syncAria();
          return true;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          dropdown.setSelected(dropdown.state.selectedIndex - 1);
          syncAria();
          return true;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          // Only consume the key when there is a real candidate to pick;
          // otherwise let the editor handle Enter/Tab normally.
          if (dropdown.state.items.length === 0) return false;
          event.preventDefault();
          dropdown.selectCurrent();
          return true;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          teardown();
          return true;
        }
        return false;
      },
      onExit() {
        teardown();
      },
    };
  };
}

type SuggestionCommand = NonNullable<
  SuggestionOptions<MentionCandidate, MentionCommandProps>['command']
>;
type SuggestionCommandArgs = Parameters<SuggestionCommand>[0];

/**
 * Replace the matched `@query` range with the literal `@username ` (trailing
 * space). MM parses `@username` server-side and fires the notification - no
 * markup needed.
 */
function commandHandler({ editor, range, props }: SuggestionCommandArgs) {
  editor
    .chain()
    .focus()
    .insertContentAt({ from: range.from, to: range.to }, [
      { type: 'text', text: `@${props.username} ` },
    ])
    // allowSpaces keeps the inserted `@username ` (trailing space) matching
    // the trigger, so the suggestion would re-open. Exit it in the same
    // transaction.
    .command(({ tr }) => {
      tr.setMeta(PLUGIN_KEY, { exit: true });
      return true;
    })
    .run();
}

/**
 * Tiptap extension wiring `@username` autocomplete via @tiptap/suggestion.
 * Triggered by `@` after start-of-line or whitespace; candidates are
 * channel-scoped server-side. Pass `fetch` via `.configure()`.
 */
export const MentionSuggest = Extension.create<MentionSuggestOptions>({
  name: 'mentionSuggest',
  addOptions() {
    return {
      char: '@',
      pluginKey: PLUGIN_KEY,
      fetch: null,
      accountId: null,
    };
  },
  addProseMirrorPlugins() {
    const getOptions = () => this.options;
    return [
      Suggestion<MentionCandidate, MentionCommandProps>({
        editor: this.editor,
        char: this.options.char,
        pluginKey: this.options.pluginKey,
        // Trigger only after start-of-line or whitespace so an email
        // address (foo@bar) does not pop the menu.
        allowedPrefixes: [' ', '\t', '\n'],
        startOfLine: false,
        // Allow spaces in the query so a full name ("anne schuth") can
        // disambiguate same-first-name colleagues; the inserted token stays
        // the single `@username`.
        allowSpaces: true,
        // The dropdown does its own async fetching; pass-through items.
        items: () => [],
        command: commandHandler,
        render: createRender(getOptions),
      }),
    ];
  },
});
