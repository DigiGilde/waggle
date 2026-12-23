// Central shortcut registry: single source of truth for both the document-level
// keydown dispatcher and the `?` help dialog (ShortcutHelp.vue), so a binding
// and its documentation cannot drift apart - same philosophy as cardIcons.ts.
//
// Deliberately NOT routed through here: structural, focus-bound navigation
// (arrows/Home/End/Tab/Enter in useCardKeyboardNav, Alt+arrow reordering in
// SortableSection, autocomplete and popover keys). Those satisfy WCAG 2.1.4 via
// the focus exemption and stay where they are; they appear here as helpOnly
// rows.
import { computed, ref } from 'vue';
import type { Router } from 'vue-router';

import { runAction, runOpenBubblePopover, runOpenForReply, runStep, runSwitchTrack } from './cardActionBridge';
import { isEditableTarget } from './editableTarget';
import { openMmLink } from './mmLinks';
import { altKey, modifierKey } from './platform';
import { undoLatest } from './statusNotification';
import { focusFirstCardColdStart } from '../composables/useCardKeyboardNav';
import { useComposer } from '../stores/composer';
import { isOverlayOpen } from '../stores/overlayHost';
import { useSearchOverlay } from '../stores/searchOverlay';
import { useShortcutHelp } from '../stores/shortcutHelp';

export type ShortcutId =
  | 'search' | 'compose' | 'help' | 'undo'
  | 'nav.postvak' | 'nav.todo' | 'nav.meelezen' | 'nav.readingList'
  | 'nav.search' | 'nav.channels' | 'nav.drafts' | 'nav.outbox' | 'nav.notes' | 'nav.settings'
  | 'item.openMm' | 'item.complete' | 'item.doeNu' | 'item.backlog'
  | 'item.bubble' | 'item.switchTrack' | 'item.reply'
  | 'kaart.next' | 'kaart.previous' | 'kaart.complete' | 'kaart.backlog'
  | 'kaart.switchTrack' | 'kaart.doeNu' | 'kaart.bubble' | 'kaart.reply'
  | 'editor.send' | 'editor.schedule' | 'editor.link'
  | 'editor.bold' | 'editor.italic' | 'editor.code';

export type ShortcutGroup = 'algemeen' | 'navigatie' | 'item' | 'kaart' | 'editor';

export interface ShortcutContext {
  router: Router;
}

export interface ShortcutDef {
  id?: ShortcutId;
  /** `event.key` values that trigger this entry; for helpOnly rows: display strings. */
  keys: string[];
  /**
   * For a row with more than one way to press it, where each way is itself a
   * combo: e.g. Alt+ArrowUp or Alt+K. Keys within a group join with the row's
   * own `relation` separator ("+" for a combo); groups join with "of", the
   * same word used for a plain alias. Takes over rendering from `keys` when
   * set - `keys` still needs a value for the type, but is unused.
   */
  keyGroups?: string[][];
  /** Two-step chord: press the prefix first, then one of `keys`. */
  chord?: 'g';
  /**
   * How multiple `keys` relate, for the help dialog to render. 'alias' =
   * either key does it (j/arrow, k/arrow, Home/End); 'combo' = press
   * together (Cmd+Enter, Alt+ArrowUp). Irrelevant when `keys` has one entry;
   * a chord's own prefix->key relation is sequential and shown via `chord`.
   * Also the separator used within each group when `keyGroups` is set.
   */
  relation?: 'alias' | 'combo';
  label: string;
  group: ShortcutGroup;
  /** Where this key does something, when that is narrower than its group. The
   *  help dialog prints it beside the label, so one row can say "cards only"
   *  without a group of its own. Absent = everywhere the group applies. */
  appliesTo?: 'kaart' | 'postvak';
  /** Documented in the help dialog only; the binding lives elsewhere. */
  helpOnly?: boolean;
  /** Return false when the shortcut does not apply here (event not consumed). */
  run?: (ctx: ShortcutContext) => boolean | void;
}

const ENABLED_KEY = 'waggle-shortcuts-enabled';

function storedChoice(): boolean | null {
  try {
    const stored = localStorage.getItem(ENABLED_KEY);
    return stored === null ? null : stored === '1';
  } catch {
    return null;
  }
}

// WCAG 2.1.4 kill switch for character-key shortcuts. Persisted locally so a
// reload starts from the last choice; App.vue syncs it from the backend setting
// once that resolves (source of truth). null = not known yet, which counts as
// off: someone who turned them off must not have them live in a new browser.
const choice = ref(storedChoice());
export const shortcutsEnabled = computed(() => choice.value === true);
export const shortcutsUnknown = computed(() => choice.value === null);

export function setShortcutsEnabled(v: boolean): void {
  choice.value = v;
  try {
    localStorage.setItem(ENABLED_KEY, v ? '1' : '0');
  } catch {
    // Private mode / quota: holds for this page only.
  }
}

export const CHORD_TIMEOUT_MS = 1500;

// A bare ASCII letter/digit or '/' or '?' - what the character-key dispatcher
// matches on `event.key`. Named keys ('Enter', 'Home') and symbols outside
// this set ('↓', '⌘') are never gated by shortcutsEnabled.
const PLAIN_KEY_RE = /^[a-z0-9/?]$/i;

/**
 * Groups of keys to render/evaluate together: each inner array is one way to
 * press the row, multiple groups mean "either works" (alias or keyGroups). A
 * plain or combo row is a single group of its own `keys`.
 */
export function keyGroupsFor(s: ShortcutDef): string[][] {
  if (s.keyGroups) return s.keyGroups;
  if (s.relation === 'alias') return s.keys.map((k) => [k]);
  return [s.keys];
}

// Letters as keycaps: a lone "l" in a tooltip reads as "I".
export function keyGroupLabel(group: string[]): string {
  return group.map((k) => (/^[a-z]$/.test(k) ? k.toUpperCase() : k)).join('+');
}

/**
 * True when this specific way of pressing the row only works through the
 * character-key dispatcher: a plain letter/digit/punctuation key with no
 * Cmd/Ctrl riding along. Alt/Option does not count as a live modifier here -
 * SortableSection gates Alt+letter but not Alt+arrow (see its `isLetterMove`
 * vs `isArrowMove`), so '↑' stays alive even inside an Alt+↑ group while 'k'
 * does not inside Alt+k.
 */
export function isGroupDead(group: string[]): boolean {
  if (group.includes(modifierKey())) return false;
  return group.some((k) => PLAIN_KEY_RE.test(k));
}

/**
 * True when every way of pressing this row is dead: a chord (needs the
 * dispatcher just to start), or a row whose groups are all letter-gated. A
 * row with a live alternative (e.g. '↓' aliasing 'j') stays alive as a row -
 * only its dead group gets marked in the help dialog.
 */
export function isRowDead(s: ShortcutDef): boolean {
  if (s.chord) return true;
  return keyGroupsFor(s).every(isGroupDead);
}

function goTo(name: string) {
  return (ctx: ShortcutContext) => {
    void ctx.router.push({ name });
  };
}

/**
 * Open the focused item's own "Open in Mattermost" link - a card's (CardRow)
 * or, in the Postvak, the focused message's (MessagePromoteMenu). The message
 * is looked up first: it sits inside a row that is itself a card-id element,
 * so searching the row would hand back its first message rather than the one
 * with focus.
 */
function openFocusedCardInMattermost(): boolean | void {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  const card = active.closest('[data-post-id]') ?? active.closest('[data-card-id]');
  const href = card?.querySelector('[data-mm-open]')?.getAttribute('href');
  if (!href) return false;
  openMmLink(href);
}

export const SHORTCUTS: ShortcutDef[] = [
  // -- algemeen --------------------------------------------------------------
  { id: 'search', keys: ['/'], label: 'Zoek op deze pagina', group: 'algemeen', run: () => { useSearchOverlay().open(); } },
  { id: 'compose', keys: ['c'], label: 'Nieuw bericht opstellen', group: 'algemeen', run: () => { useComposer().open(); } },
  { id: 'help', keys: ['?'], label: 'Deze sneltoetsen tonen', group: 'algemeen', run: () => { useShortcutHelp().open(); } },
  { id: 'undo', keys: ['z'], label: 'Laatste statuswijziging ongedaan maken', group: 'algemeen', run: () => undoLatest() },
  { keys: ['Esc'], label: 'Sluiten', group: 'algemeen', helpOnly: true },
  // -- navigatie (g-chords) --------------------------------------------------
  { id: 'nav.postvak', keys: ['p'], chord: 'g', label: 'Naar postvak', group: 'navigatie', run: goTo('postvak') },
  { id: 'nav.todo', keys: ['t'], chord: 'g', label: 'Naar nog te doen', group: 'navigatie', run: goTo('nog-te-doen') },
  { id: 'nav.meelezen', keys: ['m'], chord: 'g', label: 'Naar meelezen', group: 'navigatie', run: goTo('meelezen') },
  { id: 'nav.readingList', keys: ['l'], chord: 'g', label: 'Naar leeslijst', group: 'navigatie', run: goTo('reading-list') },
  { id: 'nav.search', keys: ['z'], chord: 'g', label: 'Naar zoeken', group: 'navigatie', run: goTo('search') },
  { id: 'nav.channels', keys: ['k'], chord: 'g', label: 'Naar kanalen', group: 'navigatie', run: goTo('channels') },
  { id: 'nav.drafts', keys: ['c'], chord: 'g', label: 'Naar concepten', group: 'navigatie', run: goTo('drafts') },
  { id: 'nav.outbox', keys: ['u'], chord: 'g', label: 'Naar uitgaande post', group: 'navigatie', run: goTo('outbox') },
  { id: 'nav.notes', keys: ['n'], chord: 'g', label: 'Naar notities', group: 'navigatie', run: goTo('notes') },
  { id: 'nav.settings', keys: ['s'], chord: 'g', label: 'Naar instellingen', group: 'navigatie', run: goTo('settings') },
  { keys: ['↓', 'j'], relation: 'alias', label: 'Volgende kaart of bericht', group: 'navigatie', helpOnly: true },
  { keys: ['↑', 'k'], relation: 'alias', label: 'Vorige kaart of bericht', group: 'navigatie', helpOnly: true },
  { keys: ['→'], label: 'Meteen naar het eerste bericht van een rij', group: 'navigatie', appliesTo: 'postvak', helpOnly: true },
  { keys: ['←'], label: 'Terug naar de rij zelf', group: 'navigatie', appliesTo: 'postvak', helpOnly: true },
  { keys: ['Home', 'End'], relation: 'alias', label: 'Eerste/laatste van de sectie', group: 'navigatie', helpOnly: true },
  { keys: ['Enter'], label: 'Kaart openen, of een rij in- en uitklappen', group: 'navigatie', helpOnly: true },
  // -- op het item met focus -------------------------------------------------
  { id: 'item.openMm', keys: ['m'], label: 'Openen in Mattermost', group: 'item', run: openFocusedCardInMattermost },
  { id: 'item.complete', keys: ['v'], label: 'Voltooien / als gelezen markeren', group: 'item', appliesTo: 'kaart', run: () => runAction('v') },
  { id: 'item.doeNu', keys: ['d'], label: 'Naar doe nu / nog te lezen', group: 'item', appliesTo: 'kaart', run: () => runAction('d') },
  { id: 'item.backlog', keys: ['l'], label: 'Naar backlog', group: 'item', appliesTo: 'kaart', run: () => runAction('l') },
  { id: 'item.bubble', keys: ['b'], label: 'Bubble up plannen', group: 'item', appliesTo: 'kaart', run: () => runOpenBubblePopover() },
  { id: 'item.switchTrack', keys: ['w'], label: 'Verplaats naar andere lijst', group: 'item', appliesTo: 'kaart', run: () => runSwitchTrack() },
  { id: 'item.reply', keys: ['r'], label: 'Beantwoorden (kaart of bericht)', group: 'item', run: () => runOpenForReply() },
  {
    keys: [],
    keyGroups: [[altKey(), '↑'], [altKey(), 'k']],
    relation: 'combo',
    label: 'Kaart omhoog verplaatsen',
    group: 'item',
    appliesTo: 'kaart',
    helpOnly: true,
  },
  {
    keys: [],
    keyGroups: [[altKey(), '↓'], [altKey(), 'j']],
    relation: 'combo',
    label: 'Kaart omlaag verplaatsen',
    group: 'item',
    appliesTo: 'kaart',
    helpOnly: true,
  },
  // -- geopende kaart ---------------------------------------------------------
  // The same keys as above, where they do something else on the page of a
  // message: CardDetails.vue takes them through cardActionBridge.
  { id: 'kaart.next', keys: ['j'], label: 'Volgende kaart (blijft open)', group: 'kaart', helpOnly: true },
  { id: 'kaart.previous', keys: ['k'], label: 'Vorige kaart (blijft open)', group: 'kaart', helpOnly: true },
  { id: 'kaart.complete', keys: ['v'], label: 'Voltooien / als gelezen markeren, dan volgende kaart', group: 'kaart', helpOnly: true },
  { id: 'kaart.backlog', keys: ['l'], label: 'Naar backlog, dan volgende kaart', group: 'kaart', helpOnly: true },
  { id: 'kaart.switchTrack', keys: ['w'], label: 'Verplaats naar andere lijst, dan volgende kaart', group: 'kaart', helpOnly: true },
  { id: 'kaart.doeNu', keys: ['d'], label: 'Naar doe nu / nog te lezen (blijft op deze kaart)', group: 'kaart', helpOnly: true },
  { id: 'kaart.bubble', keys: ['b'], label: 'Bubble up plannen, dan volgende kaart', group: 'kaart', helpOnly: true },
  { id: 'kaart.reply', keys: ['r'], label: 'Cursor in antwoordveld zetten', group: 'kaart', helpOnly: true },
  // -- opstellen en bewerken -------------------------------------------------
  { id: 'editor.send', keys: [modifierKey(), 'Enter'], relation: 'combo', label: 'Bericht verzenden', group: 'editor', helpOnly: true },
  {
    id: 'editor.schedule',
    keys: [modifierKey(), 'Shift', 'Enter'],
    relation: 'combo',
    label: 'Bericht inplannen',
    group: 'editor',
    helpOnly: true,
  },
  { id: 'editor.link', keys: [modifierKey(), 'k'], relation: 'combo', label: 'Link invoegen', group: 'editor', helpOnly: true },
  // Bound by nldd-rich-text-editor's own keymap, not by Waggle.
  { id: 'editor.bold', keys: [modifierKey(), 'b'], relation: 'combo', label: 'Vet', group: 'editor', helpOnly: true },
  { id: 'editor.italic', keys: [modifierKey(), 'i'], relation: 'combo', label: 'Cursief', group: 'editor', helpOnly: true },
  { id: 'editor.code', keys: [modifierKey(), 'e'], relation: 'combo', label: 'Code', group: 'editor', helpOnly: true },
  // Tab is left out on purpose: nesting a list item with it is what every
  // editor does; Escape is listed because it is the only way out where Tab
  // indents.
  { keys: ['Esc'], label: 'Tekstveld verlaten', group: 'editor', helpOnly: true },
];

function shortcutDef(id: ShortcutId): ShortcutDef {
  const def = SHORTCUTS.find((s) => s.id === id);
  if (!def) throw new Error(`unknown shortcut id: ${id}`);
  return def;
}

// Empty for a row that is dead while letter shortcuts are off; NLDD then drops the hint.
export function shortcutFor(id: ShortcutId): string {
  const def = shortcutDef(id);
  if (!shortcutsEnabled.value && isRowDead(def)) return '';
  const group = keyGroupsFor(def).find((g) => shortcutsEnabled.value || !isGroupDead(g));
  if (!group) return '';
  const keys = keyGroupLabel(group);
  return def.chord ? `${keyGroupLabel([def.chord])} ${keys}` : keys;
}

// j/k: to the next or previous message on the page of one. In a list they
// focus the first card when nothing in it has focus yet. Not in SHORTCUTS - the
// helpOnly j/k rows above document both, and in a list this is only the entry
// point into what the container's own listener does: focusFirstCardColdStart
// returns false when a card already has focus, leaving that keydown to it.
const STEP: ShortcutDef[] = [
  { keys: ['j'], label: '', group: 'item', run: () => runStep(1) || focusFirstCardColdStart() },
  { keys: ['k'], label: '', group: 'item', run: () => runStep(-1) || focusFirstCardColdStart() },
];

const runtime = [...SHORTCUTS.filter((s) => !s.helpOnly && s.run), ...STEP];

/**
 * One document-level keydown handler for every character-key shortcut.
 * Guards, in order: modifiers, editable target (shadow-DOM-safe), open modal,
 * the shortcuts_enabled setting, then chord state, then plain keys.
 */
export function createShortcutDispatcher(ctx: ShortcutContext): (e: KeyboardEvent) => void {
  let chordPending = false;
  let chordTimer: ReturnType<typeof setTimeout> | undefined;

  function clearChord() {
    chordPending = false;
    if (chordTimer !== undefined) clearTimeout(chordTimer);
  }

  return (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e)) {
      clearChord();
      return;
    }
    if (isOverlayOpen()) {
      clearChord();
      return;
    }
    if (!shortcutsEnabled.value) return;

    if (chordPending) {
      clearChord();
      const def = runtime.find((s) => s.chord === 'g' && s.keys.includes(e.key));
      // An unknown second key cancels the chord AND swallows nothing else:
      // "g then c" must never fall through to plain "c" (compose).
      if (def && def.run!(ctx) !== false) e.preventDefault();
      return;
    }

    if (e.key === 'g') {
      chordPending = true;
      chordTimer = setTimeout(() => {
        chordPending = false;
      }, CHORD_TIMEOUT_MS);
      e.preventDefault();
      return;
    }

    const def = runtime.find((s) => !s.chord && s.keys.includes(e.key));
    if (def && def.run!(ctx) !== false) e.preventDefault();
  };
}
