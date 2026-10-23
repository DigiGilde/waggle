<!--
  Markdown editor on NLDD's <nldd-text-editor> (CodeMirror 6), the typing
  surface behind MessageEditor. A *source* editor: `value` is the document, so
  there is no parse/serialise round-trip and what you type is what Mattermost
  receives. The syntax markers are hidden by default (see hideMarkers.ts).

  The @-mention, ~channel and :shortcode typeaheads are ours rather than the
  element's; see WaggleTextEditor.ts.
-->
<script setup lang="ts">
import { computePosition, flip, offset, shift, type ReferenceElement } from '@floating-ui/dom';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';

import { useSettings } from '../../../api/hooks';
import { getAllEmojiEntries, searchEmojiByShortcode, type EmojiEntry } from '../../../lib/emojiLookup';
import { recentChannels, recentMentions } from '../../../lib/recentPicks';
import type { ChannelCandidate, MentionCandidate } from '../../../types/api';
import { channelInsertText, channelLabel } from './channelPick';
import { addRecent, loadRecents } from './emojiRecents';
import { emptyMessage, type TypeaheadMode as Mode } from './typeaheadMessages';
import type { ChannelSource, MentionSource } from '../../../types/api';

import ChannelDropdown from './ChannelDropdown.vue';
import EmojiDropdown from './EmojiDropdown.vue';
import MentionDropdown from './MentionDropdown.vue';
import type { WaggleTextEditor } from './WaggleTextEditor';
import './WaggleTextEditor';

const props = withDefaults(
  defineProps<{
    value: string;
    onChange: (markdown: string) => void;
    placeholder?: string;
    readOnly?: boolean;
    onKeyDown?: (e: KeyboardEvent) => void;
    /** Called once the element is up, with the editor itself. */
    onReady?: (el: WaggleTextEditor) => void;
    /** Enable the notes-only `<u>` / `<mark>` support. */
    notesMarks?: boolean;
    /** Minimum visible lines - the element's own floor for the typing surface. */
    rows?: number;
    /**
     * Called on a bare Escape. Return true when focus was moved somewhere else,
     * which keeps the event from reaching the dialog and closing it.
     */
    onEscape?: () => boolean;
    accessibleLabel?: string;
    /** @-mention candidate source; omit to disable mentions. */
    mentions?: MentionSource | null;
    /** ~channel candidate source; omit to disable channel links. */
    channels?: ChannelSource | null;
    /**
     * Why `@` cannot produce candidates yet, shown instead of the "keep typing"
     * guidance. `@` only: `~` spans every team and needs no channel.
     */
    mentionUnavailableHint?: string | null;
  }>(),
  {
    readOnly: false,
    mentions: null,
    channels: null,
    notesMarks: false,
    rows: 2,
    mentionUnavailableHint: null,
  },
);

const editorEl = shallowRef<WaggleTextEditor | null>(null);
const settings = useSettings();
const checkSpelling = computed(() => settings.data.value?.spellcheck_enabled ?? true);
const popEl = ref<HTMLElement | null>(null);

/** Suppress the echo when we push `value` into the element ourselves. */
let lastEmitted = props.value;

/* ---------------------------------------------------------------- typeahead */

interface Suggest {
  mode: Mode;
  from: number;
  to: number;
  index: number;
  hasQuery: boolean;
}
const suggest = ref<Suggest | null>(null);
const mentionItems = ref<MentionCandidate[]>([]);
const emojiItems = ref<EmojiEntry[]>([]);
const channelItems = ref<ChannelCandidate[]>([]);

type Item = MentionCandidate | EmojiEntry | ChannelCandidate;

function activeItems(mode: Mode): readonly Item[] {
  if (mode === 'emoji') return emojiItems.value;
  if (mode === 'channel') return channelItems.value;
  return mentionItems.value;
}

// Allows one space inside the query, so a full name ("@anne schuth") is
// searchable. The accented range keeps Dutch names intact, which \w (ASCII)
// would truncate.
const MENTION_AT = /(?:^|\s)(@([\w.\-À-ɏ]*(?: [\w.\-À-ɏ]+)?))$/u;
const EMOJI_COLON = /(?:^|\s)(:([a-z0-9_+-]*))$/;
// Mattermost's channel-slug charset, case-insensitive as MM's own trigger is:
// the search matches display names too, so `~Directie` has to reach the server.
const CHANNEL_TILDE = /(?:^|\s)(~([a-z0-9._-]*))$/i;
/** Bare `:` shows a starter set rather than the whole emoji list. */
const MAX_INITIAL = 25;

/**
 * Bumped by every refresh AND every close, so a mention fetch that resolves
 * late cannot overwrite a newer query or reopen a list the user just dismissed.
 */
let fetchSeq = 0;

function close(): void {
  fetchSeq += 1;
  suggest.value = null;
  mentionItems.value = [];
  emojiItems.value = [];
  channelItems.value = [];
}

async function refresh(): Promise<void> {
  const el = editorEl.value;
  if (!el || props.readOnly) return close();
  const ctx = el.caretContext();
  if (!ctx) return close();
  // In code a shortcode and an @name are literal text on both ends, so a list
  // here can only insert something the user did not mean - and Tab, which
  // indents inside a fence, would be the key that commits it.
  if (ctx.inCode) return close();
  const seq = ++fetchSeq;

  const emoji = EMOJI_COLON.exec(ctx.textBefore);
  if (emoji) {
    const query = emoji[2];
    const items = query ? searchEmojiByShortcode(query, 100) : starterSet();
    if (!items.length) return close();
    emojiItems.value = items;
    suggest.value = {
      mode: 'emoji',
      from: ctx.pos - emoji[1].length,
      to: ctx.pos,
      index: 0,
      hasQuery: !!query,
    };
    void place();
    return;
  }

  const mention = props.mentions ? MENTION_AT.exec(ctx.textBefore) : null;
  if (mention) {
    const query = mention[2];
    const found = (await props.mentions?.fetch(query)) ?? [];
    if (seq !== fetchSeq) return;
    // No hits still opens the list: the empty state explains why, where showing
    // nothing reads as "mentions are broken".
    const items = query ? found : recentMentions.order(found);
    mentionItems.value = items;
    suggest.value = {
      mode: 'mention',
      from: ctx.pos - mention[1].length,
      to: ctx.pos,
      index: 0,
      hasQuery: !!query,
    };
    void place();
    return;
  }

  const channel = props.channels ? CHANNEL_TILDE.exec(ctx.textBefore) : null;
  if (channel) {
    const query = channel[2];
    const found = (await props.channels?.fetch(query)) ?? [];
    if (seq !== fetchSeq) return;
    channelItems.value = query ? found : recentChannels.order(found);
    suggest.value = {
      mode: 'channel',
      from: ctx.pos - channel[1].length,
      to: ctx.pos,
      index: 0,
      hasQuery: !!query,
    };
    void place();
    return;
  }

  close();
}

/**
 * What a bare `:` shows: most-recently-used first, then the head of the full
 * list. Deduped, or a recent would appear twice (and Vue would see two rows
 * with the same key).
 */
function starterSet(): EmojiEntry[] {
  const all = getAllEmojiEntries();
  const byShortcode = new Map(all.map((e) => [e.shortcode, e]));
  const recents = loadRecents()
    .map((s) => byShortcode.get(s))
    .filter((e): e is EmojiEntry => !!e);
  const seen = new Set(recents.map((e) => e.shortcode));
  const rest = all.filter((e) => !seen.has(e.shortcode));
  return [...recents, ...rest].slice(0, MAX_INITIAL);
}

/**
 * Anchor the list on the caret, flipping above when there is no room below.
 * Awaits a tick first: on the render that opens the list, `popEl` is not bound
 * yet and the list would stay at its 0,0 origin.
 */
async function place(): Promise<void> {
  await nextTick();
  const el = editorEl.value;
  const pop = popEl.value;
  if (!el || !pop) return;
  const rect = el.caretRect();
  if (!rect) return;
  const anchor: ReferenceElement = { getBoundingClientRect: () => rect, contextElement: el };
  const { x, y } = await computePosition(anchor, pop, {
    // `.pop` is `position: fixed`, and the two have to agree: the default
    // `absolute` strategy returns document coordinates, so the list lands the
    // page's scroll offset too low - off screen on any card that scrolls.
    strategy: 'fixed',
    placement: 'bottom-start',
    middleware: [offset(4), flip(), shift({ padding: 8 })],
  });
  pop.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}

/** Commit an explicitly clicked row (which need not be the selected one). */
function pick(item: Item): void {
  const s = suggest.value;
  if (!s) return;
  const list: readonly unknown[] = activeItems(s.mode);
  const index = list.indexOf(item);
  if (index >= 0) s.index = index;
  commit();
}

function commit(): void {
  const s = suggest.value;
  const el = editorEl.value;
  if (!s || !el) return;
  if (s.mode === 'emoji') {
    const item = emojiItems.value[s.index];
    if (!item) return;
    addRecent(item.shortcode);
    el.replaceRange(s.from, s.to, `${item.emoji} `);
  } else if (s.mode === 'channel') {
    const item = channelItems.value[s.index];
    if (!item) return;
    recentChannels.record(item.id);
    el.replaceRange(s.from, s.to, channelInsertText(item));
  } else {
    const item = mentionItems.value[s.index];
    if (!item) return;
    recentMentions.record(item.username);
    // The literal `@username ` Mattermost parses server-side to fire the
    // notification - not a markdown link.
    el.replaceRange(s.from, s.to, `@${item.username} `);
  }
  close();
}

/** Keep the highlighted option visible in the scrollable list. */
async function revealActive(): Promise<void> {
  await nextTick();
  popEl.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
}

function onKeyDownCapture(e: KeyboardEvent): void {
  const s = suggest.value;
  const count = s ? activeItems(s.mode).length : 0;
  if (s && count) {
    if (e.key === 'ArrowDown') {
      s.index = (s.index + 1) % count;
      void revealActive();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === 'ArrowUp') {
      s.index = (s.index - 1 + count) % count;
      void revealActive();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      commit();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === 'Escape') {
      close();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
  }
  // Backspace right after a list marker: delete one character, not the whole
  // `- `. See WaggleTextEditor.atListMarkerEnd for why this is intercepted here
  // rather than bound as a keymap.
  if (
    e.key === 'Backspace' &&
    !e.metaKey && !e.ctrlKey && !e.altKey &&
    editorEl.value?.atListMarkerEnd()
  ) {
    editorEl.value.deleteCharBackward();
    e.preventDefault();
    e.stopPropagation();
    return;
  }

  // Tab indents a list item, so it can no longer be the way out of the field.
  // Escape takes that job: it moves focus to the toolbar and stops there, and
  // the next Escape - now outside the editor - closes the dialog as before.
  // Without this the editor would be a keyboard trap (WCAG 2.1.2): measured,
  // Escape from inside closes the whole composer rather than releasing focus.
  if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    const next = props.onEscape?.();
    if (next) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
  }

  // Capture phase, because CodeMirror binds keydown inside the shadow root and
  // would otherwise swallow Ctrl/Cmd+Enter and Ctrl/Cmd+K first.
  props.onKeyDown?.(e);
}

/* ------------------------------------------------------------------ wiring */

function onInput(e: Event): void {
  const el = e.target as WaggleTextEditor;
  if (el.value === lastEmitted) return;
  lastEmitted = el.value;
  props.onChange(el.value);
  void refresh();
}

watch(
  () => props.value,
  (next) => {
    const el = editorEl.value;
    if (!el || next === lastEmitted) return;
    lastEmitted = next;
    el.value = next;
  },
);

watch(
  () => props.readOnly,
  (ro) => {
    if (editorEl.value) editorEl.value.readonly = ro;
  },
);

// The setter reconfigures a live compartment, so this can change after mount.
watch(
  () => props.notesMarks,
  (on) => {
    if (editorEl.value) editorEl.value.notesMarks = on;
  },
);

watch(checkSpelling, (on) => {
  if (editorEl.value) editorEl.value.checkSpelling = on;
});

/**
 * The element reports selection changes as well as edits. Without this a click
 * or an arrow key leaves the open list pointing at the range it was opened on,
 * and Enter would then replace text somewhere else entirely.
 */
function onEditorState(): void {
  if (suggest.value) void refresh();
}

const LISTBOX_ID = 'nldd-composer-listbox';

/** Rendered by the open dropdown and announced below; one string, one source. */
const emptyText = computed(() => {
  const s = suggest.value;
  return s ? emptyMessage(s.mode, s.hasQuery, props.mentionUnavailableHint) : '';
});

/**
 * The list is announced through a live region, not a combobox: the focused
 * element is CodeMirror's contenteditable inside the element's shadow root, and
 * aria-controls / aria-activedescendant are IDREFs, which do not cross a shadow
 * boundary. role="combobox" on the host would also drop the textbox role the
 * editor really has. Fixing it properly needs an API on the component.
 */
const announcement = computed(() => {
  const s = suggest.value;
  if (!s) return '';
  const items = activeItems(s.mode);
  if (!items.length) return emptyText.value;
  const active = items[s.index];
  const label =
    s.mode === 'emoji'
      ? `:${(active as EmojiEntry).shortcode}:`
      : s.mode === 'channel'
        ? channelLabel(active as ChannelCandidate)
        : (active as MentionCandidate).display_name || (active as MentionCandidate).username;
  const count = items.length === 1 ? '1 resultaat' : `${items.length} resultaten`;
  return `${count}, ${label} geselecteerd`;
});

onMounted(() => {
  const el = editorEl.value;
  if (!el) return;
  el.value = props.value;
  el.readonly = props.readOnly;
  el.notesMarks = props.notesMarks;
  el.checkSpelling = checkSpelling.value;
  el.addEventListener('nldd-text-editor-state', onEditorState);
  lastEmitted = props.value;
  // Fire once on mount so a caller that persists the value has it.
  props.onChange(props.value);
  props.onReady?.(el);
});

onBeforeUnmount(close);

</script>

<template>
  <div :class="$style.wrap">
    <waggle-text-editor
      ref="editorEl"
      appearance="simple"
      resize="auto"
      :rows="rows"
      :placeholder="placeholder"
      :accessible-label="accessibleLabel"
      @input="onInput"
      @keydown.capture="onKeyDownCapture"
      @focusout="close"
    />
    <p
      class="visually-hidden"
      role="status"
      aria-live="polite"
    >{{ announcement }}</p>
    <div
      v-if="suggest"
      ref="popEl"
      :class="$style.pop"
    >
      <MentionDropdown
        v-if="suggest.mode === 'mention'"
        :items="mentionItems"
        :selected-index="suggest.index"
        :account-id="mentions?.accountId ?? null"
        :empty-message="emptyText"
        :listbox-id="LISTBOX_ID"
        @pick="pick"
      />
      <ChannelDropdown
        v-else-if="suggest.mode === 'channel'"
        :items="channelItems"
        :selected-index="suggest.index"
        :empty-message="emptyText"
        :listbox-id="LISTBOX_ID"
        @pick="pick"
      />
      <EmojiDropdown
        v-else
        :items="emojiItems"
        :selected-index="suggest.index"
        :empty-message="emptyText"
        :listbox-id="LISTBOX_ID"
        @pick="pick"
      />
    </div>
  </div>
</template>

<style module>
/* `appearance="simple"` is flush by design - the composition owns the chrome - so
   the text would sit 5px from the box border while the toolbar's button labels
   sit at 12px, and the row below would read as indented. On the wrapper, not
   the editor: NLDD drives .cm-content padding from private `--_` tokens we
   should not reach into. */
.wrap {
  display: block;
  width: 100%;
  padding: var(--primitives-space-8);
}

/* Fixed, so the list escapes the composer's overflow; Floating UI writes the
   transform. */
.pop {
  position: fixed;
  top: 0;
  left: 0;
  /* Above the composer, below a dialog: a dialog sits in the browser top layer,
     which no z-index reaches anyway. --z-overlay does not exist in this repo. */
  z-index: 1000;
}
</style>
