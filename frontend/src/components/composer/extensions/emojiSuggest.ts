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

import {
  getAllEmojiEntries,
  searchEmojiByShortcode,
  type EmojiEntry,
} from '../../../lib/emojiLookup';
import { overlayHostElement } from '../../../stores/overlayHost';
import { addRecent, loadRecents } from './emojiRecents';
import { KAOMOJI_MAP } from './kaomoji';
import dropdownStyles from './emojiSuggest.module.css';

/** Match if `query` (without the leading `:`) equals a kaomoji's tail. */
function matchKaomoji(query: string): EmojiEntry | null {
  const target = `:${query}`;
  for (const k of KAOMOJI_MAP) {
    if (k.pattern === target) {
      return { shortcode: k.pattern, emoji: k.emoji, aliases: [k.pattern] };
    }
  }
  return null;
}

const PLUGIN_KEY = new PluginKey('emoji-suggest');
// On the bare `:` trigger we show a 25-entry starter so the dropdown
// confirms it is alive without listing 1800+ entries. Once the user types
// anything, we surface all matches and let the scrollable list (CSS
// max-height + overflow) handle long result sets - capped only as a
// soft safety net. In both cases we promote MRU shortcodes to the top
// (see emojiRecents).
const MAX_INITIAL = 25;
const MAX_SEARCH = 100;

/**
 * Hydrate stored shortcodes back to EmojiEntry objects, dropping any whose
 * shortcode no longer exists in the emojibase data (defensive against data
 * upgrades).
 */
function recentEntries(): EmojiEntry[] {
  const all = getAllEmojiEntries();
  const byShortcode = new Map(all.map((e) => [e.shortcode, e]));
  return loadRecents()
    .map((sc) => byShortcode.get(sc))
    .filter((e): e is EmojiEntry => e !== undefined);
}

/**
 * Render-state for the dropdown rendered by floating-ui. Holds the current
 * items, highlighted index, and the function called by Suggestion when the
 * user commits a selection.
 */
interface DropdownState {
  items: EmojiEntry[];
  selectedIndex: number;
  command: (props: { emoji: string; shortcode: string }) => void;
}

interface DropdownInstance {
  el: HTMLElement;
  list: HTMLElement;
  state: DropdownState;
  inputId: string;
  setItems: (items: EmojiEntry[]) => void;
  setSelected: (index: number) => void;
  selectCurrent: () => void;
  destroy: () => void;
}

let inputCounter = 0;

function createDropdown(initial: DropdownState): DropdownInstance {
  inputCounter += 1;
  const inputId = `emoji-suggest-${inputCounter}`;

  const el = document.createElement('div');
  el.className = dropdownStyles.dropdown;
  el.setAttribute('role', 'listbox');
  el.setAttribute('aria-label', 'Emoji-suggesties');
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

  function render() {
    list.replaceChildren();
    if (state.items.length === 0) {
      const empty = document.createElement('li');
      empty.className = dropdownStyles.empty;
      empty.textContent = 'Geen emoji gevonden';
      list.appendChild(empty);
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

      const glyph = document.createElement('span');
      glyph.className = dropdownStyles.glyph;
      glyph.textContent = entry.emoji;
      const label = document.createElement('span');
      label.className = dropdownStyles.label;
      label.textContent = `:${entry.shortcode}:`;

      li.appendChild(glyph);
      li.appendChild(label);

      li.addEventListener('mousedown', (e) => {
        // mousedown so the editor's blur does not race with the click.
        e.preventDefault();
        state.selectedIndex = index;
        instance.selectCurrent();
      });

      list.appendChild(li);
    });
  }

  function setItems(items: EmojiEntry[]) {
    state.items = items;
    state.selectedIndex = 0;
    render();
  }

  function setSelected(index: number) {
    if (state.items.length === 0) return;
    const next = ((index % state.items.length) + state.items.length) % state.items.length;
    state.selectedIndex = next;
    render();
    // Scroll the highlighted item into view inside the list.
    const target = list.querySelector<HTMLElement>(`#${inputId}-opt-${next}`);
    target?.scrollIntoView({ block: 'nearest' });
  }

  function selectCurrent() {
    const entry = state.items[state.selectedIndex];
    if (!entry) return;
    state.command({ emoji: entry.emoji, shortcode: entry.shortcode });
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
    setSelected,
    selectCurrent,
    destroy,
  };

  render();
  return instance;
}

type SuggestionRender = NonNullable<
  SuggestionOptions<EmojiEntry, { emoji: string; shortcode: string }>['render']
>;

/**
 * Build a virtual reference element from a Suggestion clientRect-callback so
 * floating-ui can position the popup at the caret. The rect is recomputed on
 * every layout pass via getBoundingClientRect; floating-ui's autoUpdate keeps
 * the popup glued to the caret on scroll/resize.
 */
function makeVirtualReference(
  getRect: () => DOMRect | null,
): ReferenceElement {
  return {
    getBoundingClientRect: () => {
      const rect = getRect();
      return rect ?? new DOMRect(0, 0, 0, 0);
    },
  };
}

/**
 * Suggestion-render that wires @floating-ui/dom and the dropdown together.
 * floating-ui's computePosition is async, so we kick off updates without
 * awaiting them; autoUpdate handles scroll/resize automatically and the
 * cleanup is invoked on Escape and onExit.
 */
function createRender(): SuggestionRender {
  return () => {
    let dropdown: DropdownInstance | null = null;
    let cleanupAutoUpdate: (() => void) | null = null;
    let getClientRect: (() => DOMRect | null) | null = null;

    function position(reference: ReferenceElement, popup: HTMLElement) {
      // computePosition is async; it returns the absolute coords the popup
      // should be placed at given placement + middleware.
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
          // jsdom or layoutless envs - ignore positioning errors so the
          // listbox remains in the DOM for tests to query.
        });
    }

    function ensure(props: SuggestionProps<EmojiEntry, { emoji: string; shortcode: string }>) {
      if (dropdown) return;
      dropdown = createDropdown({
        items: props.items,
        selectedIndex: 0,
        command: props.command,
      });
      // Append outside the editor so the popup escapes any overflow:hidden
      // ancestor - into the open modal when there is one, since a modal
      // <dialog> is in the top layer and <body> cannot reach it.
      overlayHostElement().appendChild(dropdown.el);

      getClientRect = props.clientRect ?? null;
      if (!getClientRect) return;
      const reference = makeVirtualReference(getClientRect);
      // autoUpdate listens for scroll/resize/layout-shifts and re-runs the
      // updater every time. computePosition is async; the wrapper here keeps
      // it firing without awaiting.
      cleanupAutoUpdate = autoUpdate(reference, dropdown.el, () => {
        if (dropdown) position(reference, dropdown.el);
      });
    }

    function teardown() {
      cleanupAutoUpdate?.();
      cleanupAutoUpdate = null;
      dropdown?.destroy();
      dropdown = null;
      getClientRect = null;
    }

    return {
      onStart(props) {
        ensure(props);
        dropdown?.setItems(props.items);
        // `props.command` closes over the live `range` at activation; refresh
        // on every update so the user's selection range stays in sync with
        // their typing - otherwise pressing Enter only replaces the trigger
        // char, not the whole `:foo` query they typed afterwards.
        if (dropdown) dropdown.state.command = props.command;
      },
      onUpdate(props) {
        ensure(props);
        dropdown?.setItems(props.items);
        if (dropdown) dropdown.state.command = props.command;
        // The clientRect-getter changes identity on every Suggestion update;
        // swap it in so autoUpdate's next tick reads the fresh range.
        getClientRect = props.clientRect ?? null;
      },
      onKeyDown(props: SuggestionKeyDownProps) {
        if (!dropdown) return false;
        const { event } = props;
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          dropdown.setSelected(dropdown.state.selectedIndex + 1);
          return true;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          dropdown.setSelected(dropdown.state.selectedIndex - 1);
          return true;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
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
  SuggestionOptions<EmojiEntry, { emoji: string; shortcode: string }>['command']
>;
type SuggestionCommandArgs = Parameters<SuggestionCommand>[0];

/**
 * Selection-handler: replace the matched range (`:foo`) with the picked
 * emoji. Falls through to the editor's main transaction so undo works.
 */
function commandHandler({ editor, range, props }: SuggestionCommandArgs) {
  // Track this shortcode as most-recently-used so it surfaces at the top of
  // the dropdown next time. Best-effort - silent if localStorage is missing.
  addRecent(props.shortcode);
  // Insert the unicode emoji + a trailing space so the user can keep typing.
  editor
    .chain()
    .focus()
    .insertContentAt(
      { from: range.from, to: range.to },
      [{ type: 'text', text: `${props.emoji} ` }],
    )
    .run();
}

/**
 * Tiptap extension wiring `:shortcode:` autocomplete via @tiptap/suggestion.
 * Triggered by `:` and 1+ word-chars; dropdown lists the top-N emoji-matches.
 */
export const EmojiSuggest = Extension.create({
  name: 'emojiSuggest',
  addOptions() {
    return {
      char: ':',
      pluginKey: PLUGIN_KEY,
    };
  },
  addProseMirrorPlugins() {
    return [
      Suggestion<EmojiEntry, { emoji: string; shortcode: string }>({
        editor: this.editor,
        char: this.options.char,
        pluginKey: this.options.pluginKey,
        // Allow trigger after start-of-line or whitespace; not after word
        // characters (so URLs or HH:MM timestamps do not pop the menu).
        allowedPrefixes: [' ', '\t', '\n'],
        startOfLine: false,
        items: ({ query }) => {
          const recents = recentEntries();
          const recentShortcodes = new Set(recents.map((e) => e.shortcode));

          if (!query) {
            // Recents first, fill with alphabetical entries the user has not
            // touched yet. Cap to MAX_INITIAL so the dropdown stays compact.
            const fill = (getAllEmojiEntries() as EmojiEntry[]).filter(
              (e) => !recentShortcodes.has(e.shortcode),
            );
            return [...recents, ...fill].slice(0, MAX_INITIAL);
          }
          // Kaomoji-tails (`:)`, `:(`, `:D`, etc): wanneer de query precies
          // matcht zetten we hem vooraan zodat `:` -> `:)` -> [Enter] direct
          // 🙂 produceert. Voor non-word tails (`)`, `(`, ...) is dit ook
          // nodig om de standaard shortcode-validatie hieronder te passeren.
          const kaomoji = matchKaomoji(query);
          // Reject non-shortcode chars (whitespace) early so HH:MM does not
          // produce stray queries; @tiptap/suggestion handles whitespace
          // separately via allowSpaces=false.
          if (/[^\w+-]/.test(query)) {
            return kaomoji ? [kaomoji] : [];
          }
          // For queries: surface recents that match the query first, then
          // append other search results minus any duplicates.
          const lowered = query.toLowerCase();
          const matchedRecents = recents.filter((e) =>
            e.shortcode.toLowerCase().includes(lowered),
          );
          const matchedRecentSet = new Set(matchedRecents.map((e) => e.shortcode));
          const others = searchEmojiByShortcode(query, MAX_SEARCH).filter(
            (e) => !matchedRecentSet.has(e.shortcode),
          );
          const combined = [...matchedRecents, ...others];
          // For word-char queries that are exactly a kaomoji pattern
          // (e.g. `:D`): put the kaomoji match first.
          if (kaomoji && !combined.some((e) => e.shortcode === kaomoji.shortcode)) {
            return [kaomoji, ...combined].slice(0, MAX_SEARCH);
          }
          return combined.slice(0, MAX_SEARCH);
        },
        command: commandHandler,
        render: createRender(),
      }),
    ];
  },
});
